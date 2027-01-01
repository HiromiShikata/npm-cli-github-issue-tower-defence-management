import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../domain/entities/Project';
import type { StoryObjectMap } from '../../../domain/entities/StoryObjectMap';
import type { IssueAttachmentUploadResult } from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import type {
  IssueComment,
  IssueRepository,
  PostedTextTarget,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';

type ProjectItemReference = {
  itemId: string;
  projectId: Project['id'];
  url: string;
  isPr: boolean;
};

type ProjectItemByIdLookup = {
  getProjectItemById: (
    projectItemId: string,
  ) => Promise<ProjectItemReference | null>;
};

const waitForPersistedAttachmentMarkdown = async (
  directory: string,
  markdown: string,
): Promise<void> => {
  for (;;) {
    const attachmentDirectory = path.join(directory, 'attachments');
    const names = await fs.promises
      .readdir(attachmentDirectory)
      .catch((): string[] => []);
    for (const name of names.filter((entry) => entry.endsWith('.json'))) {
      const record = await fs.promises
        .readFile(path.join(attachmentDirectory, name), 'utf8')
        .then((value): unknown => JSON.parse(value))
        .catch((): unknown => null);
      if (
        typeof record === 'object' &&
        record !== null &&
        'markdown' in record &&
        record.markdown === markdown
      )
        return;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};
import { AUTO_STATUS_CHECK_CONFLICT_MESSAGE } from '../../../domain/usecases/autoStatusCheckComments';
import { StaleProjectItemError } from '../../../domain/usecases/SetupTowerDefenceProjectUseCase';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import { GraphqlRateLimitError } from '../../repositories/issue/throwIfGraphqlRateLimitError';
import {
  wrapWithRateLimitWriteQueue,
  type RateLimitQueuedWrite,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import * as projectConfig from '../cli/projectConfig';
import * as consoleActionResultStore from './consoleActionResultStore';
import { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';
import { formatConsoleElapsedTimeLine } from './consoleElapsedTimeComment';
import { countCloseEvents } from './consoleCloseEventStore';
import { createDuplicateSweeper } from './consoleDuplicateSweep';
import {
  CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES,
  CONSOLE_DONE_STORY_SELECTED_TAB_NAMES,
  CONSOLE_DONE_TAB_NAMES,
  readDoneProjectItemIds,
} from './consoleDoneStore';
import {
  type ConsoleOperationContext,
  type ConsoleProjectBinding,
  handleAttachmentUpload,
  handleComment,
  handleCreateIssue,
  handleCreateWorkflowIssue,
  handleDeleteAllComments,
  handleDeleteStory,
  handleIntmux,
  handleIssueBodyUpdate,
  handleIssueCommentBodyUpdate,
  postTextWithAttachmentUpdates,
  handleProjectMaxPreparingUpdate,
  handleIssueRename,
  handleReorderStory,
  handleReview,
  handleReviewComment,
  runConsoleOperationOnce,
  resumeConsoleElapsedCommentRetries,
  handleSetDependedIssueUrl,
  handleStoryAdd,
  handleStoryColor,
  handleStoryRename,
  handleStoryUpdateDescription,
  handleTimer,
  handleTriage,
} from './consoleOperationApi';
import { createConsoleProjectResolver } from './consoleProjectResolver';
import { readProjectTimer } from './consoleProjectTimerStore';
import {
  currentExpectedStatusName,
  hasExpectedStatusNameContext,
} from './consoleRateLimitWriteRouting';
import { createWebServer } from './webServer';

const hasErrorMessage = (body: unknown): body is { error: string } =>
  typeof body === 'object' &&
  body !== null &&
  'error' in body &&
  typeof body.error === 'string';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const hasBooleanIssueCreated = (value: unknown): boolean =>
  isRecord(value) && typeof value.issueCreated === 'boolean';

const storySetAtMsOf = (body: unknown): number | null => {
  if (
    typeof body !== 'object' ||
    body === null ||
    !('storySetAtMs' in body) ||
    typeof body.storySetAtMs !== 'number'
  ) {
    return null;
  }
  return body.storySetAtMs;
};

const errorMessageOf = (body: unknown): string => {
  if (!hasErrorMessage(body)) {
    throw new Error('response body does not carry a string error message');
  }
  return body.error;
};

type UploadPlaceholderResult = {
  status: string;
  markdown: string;
};

const uploadPlaceholderResultsOf = (
  body: unknown,
): [UploadPlaceholderResult] => {
  if (
    !isRecord(body) ||
    !Array.isArray(body.results) ||
    body.results.length !== 1
  )
    throw new Error('upload placeholder was not returned');
  const result: unknown = body.results[0];
  if (
    !isRecord(result) ||
    typeof result.status !== 'string' ||
    typeof result.markdown !== 'string'
  )
    throw new Error('upload placeholder was not returned');
  return [{ status: result.status, markdown: result.markdown }];
};

describe('consoleOperationApi', () => {
  let baseDir: string;
  let issueRepository: ReturnType<
    typeof mock<IssueRepository & ProjectItemByIdLookup>
  >;
  let project: Project;
  let context: ConsoleOperationContext;

  const issue: Issue = {
    ...mock<Issue>(),
    url: 'https://github.com/o/r/issues/1',
    itemId: 'PVTI_loaded',
  };

  const projectItemFor = (
    itemId: string,
    url: string,
    isPr = url.includes('/pull/'),
  ): Issue => ({ ...issue, itemId, url, isPr });

  const defaultProjectItemIds = [
    'PVTI_pin_close_issue',
    'PVTI_pin_close_pr',
    'PVTI_pin_unnecessary_issue',
    'PVTI_pin_unnecessary_pr',
    'PVTI_pin_approve_issue',
    'PVTI_pin_approve_pr',
    'PVTI_pin_request_issue',
    'PVTI_pin_request_pr',
    'PVTI_red_same_repo',
    'PVTI_red_other_repo',
    'PVTI_not_in_project',
    'PVTI_red_request_changes',
    'PVTI_red_absent',
    'PVTI_red_get_all_error',
    'PVTI_red_related_error',
    'PVTI_red_null_project',
    'PVTI_red_empty_related',
    'PVTI_a',
    'PVTI_resolver',
    'PVTI_b',
    'PVTI_c',
    'PVTI_c_totally_wrong',
    'PVTI_elapsed_totally_wrong',
    'PVTI_row5_review',
    'PVTI_review_already_target',
    'PVTI_unnecessary',
    'PVTI_elapsed_unnecessary',
    'PVTI_unnecessary_issue_comment',
    'PVTI_unnecessary_dup',
    'PVTI_unnecessary_missing',
    'PVTI_plain_close',
    'PVTI_self',
    'PVTI_422',
    'PVTI_500',
    'PVTI_403wf',
    'PVTI_merge500',
    'PVTI_conflict',
    'PVTI_merge405',
    'PVTI_merge405other',
    'PVTI_ci',
    'PVTI_gone',
    'PVTI_close',
    'PVTI_stale_merge',
    'PVTI_stale_ci',
    'PVTI_stale_conflict',
    'PVTI_conflict_preparation_skipped',
    'PVTI_race',
    'PVTI_match_merge',
    'PVTI_unloadable_merge',
    'PVTI_triage_close_unlinked',
    'PVTI_triage_hour_unlinked',
    'PVTI_triage_close_missing',
    'PVTI_triage_hour_missing',
    'PVTI_intmux_unlinked',
    'PVTI_intmux_missing',
    'PVTI_stale_overwrite',
    'PVTI_already_target',
    'PVTI_awaiting_stale',
    'PVTI_bookkeeping_fails',
    'PVTI_status_fails',
    'PVTI_atomic',
    'PVTI_atomic_comment_failure_status_change',
    'PVTI_atomic_comment_failure',
    'PVTI_status_failure_after_comment',
    'PVTI_overlap',
    'PVTI_comment_error_log',
    'PVTI_d',
    'PVTI_status_only',
    'PVTI_story_only',
    'PVTI_story_set_at',
    'PVTI_story_set_fail',
    'PVTI_stale',
    'PVTI_case1_changed_to_preparation_skipped',
    'PVTI_case2_changed_to_other_overwritten',
    'PVTI_case2_changed_to_unset_overwritten',
    'PVTI_case2_changed_to_target_preparation',
    'PVTI_case3_unchanged_written',
    'PVTI_case4_already_target_no_write',
    'PVTI_no_expected_status_written',
    'PVTI_comment_skipped',
    'PVTI_comment_overwritten',
    'PVTI_already_target_moved_by_worker',
    'PVTI_already_target_all_equal',
    'PVTI_already_target_expected_unset',
    'PVTI_differs_from_expected_and_target',
    'PVTI_live_issue_missing',
    'PVTI_bypass_cache_check',
    'PVTI_e',
    'PVTI_f',
    'PVTI_g',
    'PVTI_1h',
    'PVTI_3h',
    'PVTI_6h',
    'PVTI_3h_wrap',
    'PVTI_1h_wrap',
    'PVTI_6h_wrap',
    'PVTI_2d',
    'PVTI_3d',
    'PVTI_5d',
    'PVTI_1mo',
    'PVTI_1mo_end',
    'PVTI_1mo_dec',
    'PVTI_elapsed_description_only',
    'PVTI_elapsed_malformed',
    'PVTI_elapsed_invalid_opened',
    'PVTI_elapsed_1day',
    'PVTI_elapsed_2days',
    'PVTI_elapsed_3days',
    'PVTI_elapsed_5days',
    'PVTI_elapsed_1week',
    'PVTI_elapsed_1month',
    'PVTI_nah',
    'PVTI_nah3',
    'PVTI_nah6',
    'PVTI_h',
    'PVTI_np',
    'PVTI_prclose',
    'PVTI_prnp',
    'PVTI_nad',
    'PVTI_nad_bad',
    'PVTI_nah_bad',
    'PVTI_nah_none',
    'PVTI_nad_clear',
    'PVTI_nad_none',
    'PVTI_nah_clear',
    'PVTI_aw',
    'PVTI_prep',
    'PVTI_todo',
    'PVTI_hour_stale',
    'PVTI_hour_other',
    'PVTI_day_stale',
    'PVTI_day_other',
    'PVTI_month_stale',
    'PVTI_month_other',
    'PVTI_agent_stale',
    'PVTI_agent_other',
    'PVTI_noproj_close',
    'PVTI_noproj_np',
    'PVTI_noproj_reviewclose',
    'PVTI_noproj_badpj',
    'PVTI_needproj_intmux',
    'PVTI_needproj_status',
    'PVTI_needproj_story',
    'PVTI_needproj_snooze',
    'PVTI_i',
    'PVTI_row9_mismatch_preparation_skipped',
    'PVTI_row9b_mismatch_overwritten',
    'PVTI_row10_match',
    'PVTI_intmux_already_target',
    'PVTI_k',
    'PVTI_x',
    'PVTI_j',
    'PVTI_dep',
    'PVTI_dep_stale',
    'PVTI_close_contract',
    'PVTI_close_issue_close',
    'PVTI_close_issue_close_not_planned',
    'PVTI_close_pull_request_close',
    'PVTI_close_pull_request_close_not_planned',
  ];

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-op-'));
    issueRepository = mock<IssueRepository & ProjectItemByIdLookup>();
    issueRepository.get.mockResolvedValue(issue);
    issueRepository.getOpenPullRequest.mockResolvedValue({
      url: 'https://github.com/o/r/pull/1',
      branchName: null,
      createdAt: new Date(0),
      isDraft: false,
      isConflicted: false,
      mergeable: 'MERGEABLE',
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isResolvedAllReviewComments: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
      ciStatusAvailability: 'AVAILABLE',
      reviewDecision: null,
    });
    issueRepository.getPullRequestDetail.mockResolvedValue({
      title: 'Test PR',
      state: 'open',
      merged: false,
      isDraft: false,
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      headRefName: 'feature',
      baseRefName: 'main',
      author: 'other-user',
      files: [],
    });
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
      'authenticated-user',
    );
    project = {
      ...mock<Project>(),
      id: 'PVT_1',
      url: 'https://github.com/orgs/acme/projects/1',
      status: {
        name: 'Status',
        fieldId: 'statusField',
        statuses: [
          {
            id: 'status_aw',
            name: 'Awaiting workspace',
            color: 'GRAY',
            description: '',
          },
          {
            id: 'status_intmux',
            name: 'In Tmux by human',
            color: 'YELLOW',
            description: '',
          },
          {
            id: 'status_todo',
            name: 'Todo',
            color: 'BLUE',
            description: '',
          },
        ],
      },
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    };
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [
        ...defaultProjectItemIds
          .filter(
            (itemId) =>
              ![
                'PVTI_np',
                'PVTI_prclose',
                'PVTI_prnp',
                'PVTI_noproj_reviewclose',
                'PVTI_close_issue_close',
                'PVTI_close_issue_close_not_planned',
                'PVTI_close_pull_request_close',
                'PVTI_close_pull_request_close_not_planned',
              ].includes(itemId),
          )
          .map((itemId) =>
            projectItemFor(
              itemId,
              /^PVTI_elapsed_(1day|2days|3days|5days|1week|1month)$/.test(
                itemId,
              )
                ? 'https://github.com/HiromiShikata/r/issues/1'
                : issue.url,
            ),
          ),
        projectItemFor('PVTI_np', 'https://github.com/o/r/issues/2'),
        projectItemFor('PVTI_prclose', 'https://github.com/o/r/pull/7'),
        projectItemFor('PVTI_prnp', 'https://github.com/o/r/pull/8'),
        projectItemFor(
          'PVTI_noproj_reviewclose',
          'https://github.com/o/r/pull/1',
        ),
        projectItemFor('PVTI_noproj_close', 'https://github.com/o/r/issues/1'),
        projectItemFor('PVTI_noproj_np', 'https://github.com/o/r/issues/1'),
        projectItemFor(
          'PVTI_close_issue_close',
          'https://github.com/o/r/issues/1',
        ),
        projectItemFor(
          'PVTI_close_issue_close_not_planned',
          'https://github.com/o/r/issues/2',
        ),
        projectItemFor(
          'PVTI_close_pull_request_close',
          'https://github.com/o/r/pull/7',
        ),
        projectItemFor(
          'PVTI_close_pull_request_close_not_planned',
          'https://github.com/o/r/pull/8',
        ),
      ],
      project,
      cacheUsed: false,
    });
    context = {
      resolveIssueRepository: () => issueRepository,
      resolveProject: async (pjcode: string) =>
        pjcode === 'acme' ? { pjcode, project } : null,
      isPjcodeConfigured: (pjcode: string) => pjcode === 'acme',
      isRepositoryConfigured: () => true,
      consoleDataOutputDir: baseDir,
      issueAttachmentRepository: null,
      resolveProjectRepository: null,
      invalidateProject: null,
      updateProjectCacheEntry: null,
      patchItemIntoQueuedTab: null,
      resolveWorkflowProjectBinding: null,
      workflowRepositoryNameWithOwner: null,
    };
  });
  describe('attachment delivery coverage', () => {
    it('replaces a new comment after restart before registration', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-restart-new-'),
      );
      try {
        let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
        const uploadAttachment = jest.fn(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveUpload = resolve;
            }),
        );
        const outbox = new ConsoleAttachmentOutbox({
          directory,
          inlineUploadWaitMs: 0,
        });
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: issue.url,
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          uploadAttachment,
        );
        let captured = '';
        issueRepository.createCommentByUrl.mockImplementation(
          async (_url, body) => {
            captured = body;
            resolveUpload([
              {
                fileName: 'image.png',
                status: 'uploaded',
                markdown: '![image](https://github.com/user-attachments/image)',
              },
            ]);
            return new Promise(() => {});
          },
        );
        void handleComment(
          { ...context, attachmentOutbox: outbox },
          { pjcode: 'acme', url: issue.url, body: stored.markdown },
        );
        while (captured === '')
          await new Promise<void>((resolve) => setImmediate(resolve));
        await waitForPersistedAttachmentMarkdown(
          directory,
          '![image](https://github.com/user-attachments/image)',
        );
        const restarted = new ConsoleAttachmentOutbox({ directory });
        issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          {
            id: 41,
            body: captured,
            author: 'test-user',
            createdAt: new Date(0),
          },
        ]);
        await restarted.processDue({
          uploadAttachment,
          executeWrite: async (requestPath, body) =>
            handleComment({ ...context, attachmentOutbox: restarted }, body),
        });
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 41 },
          '![image](https://github.com/user-attachments/image)',
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('does not retain a replacement when posting throws', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-post-throws-'),
      );
      try {
        let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
        const uploadAttachment = jest.fn(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveUpload = resolve;
            }),
        );
        const outbox = new ConsoleAttachmentOutbox({
          directory,
          inlineUploadWaitMs: 0,
        });
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: issue.url,
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          uploadAttachment,
        );
        issueRepository.createCommentByUrl.mockRejectedValue(
          Object.assign(new Error('post failed'), { status: 422 }),
        );
        const response = await handleComment(
          { ...context, attachmentOutbox: outbox },
          { pjcode: 'acme', url: issue.url, body: stored.markdown },
        );
        expect(response).toEqual({
          statusCode: 200,
          body: { ok: false, error: 'post failed' },
        });
        resolveUpload([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image](https://github.com/user-attachments/image)',
          },
        ]);
        await waitForPersistedAttachmentMarkdown(
          directory,
          '![image](https://github.com/user-attachments/image)',
        );
        const executeWrite = jest.fn();
        await outbox.processDue({ uploadAttachment, executeWrite });
        expect(executeWrite).not.toHaveBeenCalled();
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it.each([
      {
        outcome: 'success',
        result: {
          fileName: 'image.png',
          status: 'uploaded' as const,
          markdown: '![image.png](https://github.com/user-attachments/image)',
        },
      },
      {
        outcome: 'permanent failure',
        result: {
          fileName: 'image.png',
          status: 'failed' as const,
          permanent: true,
          error: 'rejected',
        },
      },
    ])(
      'registers a replacement when the upload settles during comment creation ($outcome)',
      async ({ result }) => {
        const directory = fs.mkdtempSync(
          path.join(os.tmpdir(), 'console-comment-settle-during-post-'),
        );
        const url = 'https://github.com/o/r/issues/1';
        let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
        const upload = jest.fn(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveUpload = resolve;
            }),
        );
        const outbox = new ConsoleAttachmentOutbox({
          directory,
          inlineUploadWaitMs: 0,
        });
        let postedBody = '';
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          org: 'o',
          repo: 'r',
          number: 1,
          url,
        });
        try {
          const stored = await outbox.storeUpload(
            {
              issueOrPullRequestUrl: url,
              fileName: 'image.png',
              content: new Uint8Array([1]),
            },
            upload,
          );
          issueRepository.createCommentByUrl.mockImplementation(
            async (_url, body) => {
              postedBody = body;
              resolveUpload([result]);
              await waitForPersistedAttachmentMarkdown(
                directory,
                result.status === 'uploaded'
                  ? result.markdown
                  : '(attachment upload failed: image.png)',
              );
              return {
                id: 41,
                author: 'test-user',
                body,
                createdAt: new Date(0),
              };
            },
          );
          await handleComment(
            { ...context, attachmentOutbox: outbox },
            { pjcode: 'acme', url, body: `before\n${stored.markdown}\nafter` },
          );
          issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
            {
              id: 41,
              author: 'test-user',
              body: postedBody,
              createdAt: new Date(0),
            },
          ]);
          const writes = jest.fn(
            async (requestPath: string, body: Record<string, unknown>) =>
              handleComment({ ...context, attachmentOutbox: outbox }, body),
          );
          await outbox.processDue({
            uploadAttachment: upload,
            executeWrite: writes,
          });
          const expected =
            result.status === 'uploaded'
              ? result.markdown
              : '(attachment upload failed: image.png)';
          expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
            { org: 'o', repo: 'r', commentId: 41 },
            `before\n${expected}\nafter`,
          );
        } finally {
          fs.rmSync(directory, { recursive: true, force: true });
        }
      },
    );

    it.each([
      {
        outcome: 'success',
        result: {
          fileName: 'image.png',
          status: 'uploaded' as const,
          markdown: '![image.png](https://github.com/user-attachments/image)',
        },
      },
      {
        outcome: 'permanent failure',
        result: {
          fileName: 'image.png',
          status: 'failed' as const,
          permanent: true,
          error: 'rejected',
        },
      },
    ])(
      'registers a replacement when the upload settles during comment edit ($outcome)',
      async ({ result }) => {
        const directory = fs.mkdtempSync(
          path.join(os.tmpdir(), 'console-comment-edit-settle-during-post-'),
        );
        const url = 'https://github.com/o/r/issues/1';
        let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
        const upload = jest.fn(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveUpload = resolve;
            }),
        );
        const outbox = new ConsoleAttachmentOutbox({
          directory,
          inlineUploadWaitMs: 0,
        });
        const issueForComment = {
          ...issue,
          org: 'o',
          repo: 'r',
          number: 1,
          url,
        };
        issueRepository.getIssueByUrl.mockResolvedValue(issueForComment);
        try {
          const stored = await outbox.storeUpload(
            {
              issueOrPullRequestUrl: url,
              fileName: 'image.png',
              content: new Uint8Array([1]),
            },
            upload,
          );
          issueRepository.updateIssueCommentBody.mockImplementation(
            async () => {
              resolveUpload([result]);
              await waitForPersistedAttachmentMarkdown(
                directory,
                result.status === 'uploaded'
                  ? result.markdown
                  : '(attachment upload failed: image.png)',
              );
            },
          );
          issueRepository.getIssueOrPullRequestComments.mockImplementationOnce(
            async () => [
              {
                id: 41,
                author: 'u',
                body: issueRepository.updateIssueCommentBody.mock.calls[0][1],
                createdAt: new Date(0),
              },
            ],
          );
          await handleIssueCommentBodyUpdate(
            { ...context, attachmentOutbox: outbox },
            {
              issueUrl: url,
              commentId: 41,
              body: `before\n${stored.markdown}\nafter`,
            },
          );
          const writes = jest.fn(
            async (_requestPath: string, body: Record<string, unknown>) =>
              handleIssueCommentBodyUpdate(
                { ...context, attachmentOutbox: outbox },
                body,
              ),
          );
          await outbox.processDue({
            uploadAttachment: upload,
            executeWrite: writes,
          });
          const expected =
            result.status === 'uploaded'
              ? result.markdown
              : '(attachment upload failed: image.png)';
          expect(
            issueRepository.updateIssueCommentBody,
          ).toHaveBeenLastCalledWith(
            { org: 'o', repo: 'r', commentId: 41 },
            `before\n${expected}\nafter`,
          );
        } finally {
          fs.rmSync(directory, { recursive: true, force: true });
        }
      },
    );

    it('replaces a restarted edit after its first update remains pending', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-restart-edit-'),
      );
      const url = 'https://github.com/o/r/issues/1';
      const markdown =
        '![image.png](https://github.com/user-attachments/image)';
      let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
      const uploadAttachment = jest.fn(
        () =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      try {
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          org: 'o',
          repo: 'r',
          number: 1,
          url,
        });
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: url,
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          uploadAttachment,
        );
        const postedBody = `before\n${stored.markdown}\nafter`;
        issueRepository.updateIssueCommentBody
          .mockImplementationOnce(() => new Promise(() => {}))
          .mockResolvedValue(undefined);
        void handleIssueCommentBodyUpdate(
          { ...context, attachmentOutbox: outbox },
          { issueUrl: url, commentId: 41, body: postedBody },
        );
        while (issueRepository.updateIssueCommentBody.mock.calls.length < 1)
          await new Promise<void>((resolve) => setImmediate(resolve));
        resolveUpload([
          { fileName: 'image.png', status: 'uploaded', markdown },
        ]);
        await waitForPersistedAttachmentMarkdown(directory, markdown);
        const restarted = new ConsoleAttachmentOutbox({ directory });
        issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          { id: 41, body: postedBody, author: 'user', createdAt: new Date(0) },
        ]);
        await restarted.processDue({
          uploadAttachment,
          executeWrite: async (requestPath, body) =>
            requestPath === '/api/comment'
              ? handleComment({ ...context, attachmentOutbox: restarted }, body)
              : handleIssueBodyUpdate(
                  { ...context, attachmentOutbox: restarted },
                  body,
                ),
        });
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledTimes(2);
        expect(issueRepository.updateIssueCommentBody).toHaveBeenLastCalledWith(
          { org: 'o', repo: 'r', commentId: 41 },
          `before\n${markdown}\nafter`,
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('retries a queued issue body replacement after the posted body becomes visible', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-queued-issue-body-'),
      );
      const url = 'https://github.com/o/r/issues/1';
      let clock = 0;
      let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
      const uploadAttachment = jest.fn(
        () =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
        now: () => clock,
      });
      try {
        const issueForBody = {
          ...issue,
          org: 'o',
          repo: 'r',
          number: 1,
          url,
          body: 'old',
        };
        issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(
          issueForBody,
        );
        issueRepository.getIssueByUrl.mockResolvedValue(issueForBody);
        Reflect.set(
          issueRepository,
          'updateIssueBody',
          jest
            .fn()
            .mockResolvedValue({ ok: true, queued: true, queueEntryId: 'q1' }),
        );
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: url,
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          uploadAttachment,
        );
        const postedBody = `before\n${stored.markdown}\nafter`;
        await handleIssueBodyUpdate(
          { ...context, attachmentOutbox: outbox },
          { issueUrl: url, body: postedBody },
        );
        resolveUpload([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image.png](https://github.com/user-attachments/image)',
          },
        ]);
        await waitForPersistedAttachmentMarkdown(
          directory,
          '![image.png](https://github.com/user-attachments/image)',
        );
        const executeWrite = async (
          requestPath: string,
          body: Record<string, unknown>,
        ) =>
          requestPath === '/api/issuebody'
            ? handleIssueBodyUpdate(
                { ...context, attachmentOutbox: outbox },
                body,
              )
            : requestPath === '/api/comment'
              ? handleComment({ ...context, attachmentOutbox: outbox }, body)
              : handleReview({ ...context, attachmentOutbox: outbox }, body);
        await outbox.processDue({ uploadAttachment, executeWrite });
        expect(issueRepository.updateIssueBody).toHaveBeenCalledTimes(1);
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issueForBody,
          body: postedBody,
        });
        clock += 3_600_000;
        await outbox.processDue({ uploadAttachment, executeWrite });
        expect(issueRepository.updateIssueBody).toHaveBeenLastCalledWith(
          issueForBody,
          'before\n![image.png](https://github.com/user-attachments/image)\nafter',
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('replaces queued request changes text and review summary', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-queued-request-changes-'),
      );
      const prUrl = 'https://github.com/o/r/pull/1';
      const markdown =
        '![image.png](https://github.com/user-attachments/image)';
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const uploadAttachment = jest
        .fn()
        .mockResolvedValue([
          { fileName: 'image.png', status: 'uploaded' as const, markdown },
        ]);
      try {
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: prUrl,
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          uploadAttachment,
        );
        await waitForPersistedAttachmentMarkdown(directory, markdown);
        const postedBody = `before\n${stored.markdown}\nafter`;
        issueRepository.getAllIssues.mockResolvedValue({
          issues: [projectItemFor('PVTI_pin_request_pr', prUrl, true)],
          project,
          cacheUsed: false,
        });
        issueRepository.requestChangesWithInlineComment.mockResolvedValue(
          Object.assign(mock<PostedTextTarget[]>(), {
            ok: true,
            queued: true,
            queueEntryId: 'q1',
          }),
        );
        await handleReview(
          { ...context, attachmentOutbox: outbox },
          {
            pjcode: 'acme',
            action: 'request_changes',
            actionId: 'queued-request-changes',
            prUrl,
            projectItemId: 'PVTI_pin_request_pr',
            changedFilePath: 'src/index.ts',
            commentBody: postedBody,
          },
        );
        issueRepository.listPullRequestReviewComments.mockResolvedValue([
          {
            id: 41,
            path: 'src/index.ts',
            line: 3,
            side: 'RIGHT',
            body: postedBody,
            createdAt: new Date(0),
          },
        ]);
        issueRepository.findPullRequestReviewIdByBodyContaining.mockResolvedValue(
          7,
        );
        issueRepository.getPullRequestReviewBody.mockResolvedValue(postedBody);
        const attachmentId = stored.markdown.match(
          /server-attachment:([0-9a-f-]+)/i,
        )?.[1];
        if (attachmentId === undefined) {
          throw new Error('stored markdown did not contain an attachment id');
        }
        await outbox.deferCommentBodyUpdate({
          issueUrl: prUrl,
          commentId: 41,
          commentKind: 'review',
          body: postedBody,
          attachmentIds: [attachmentId],
        });
        await outbox.deferWrite(
          '/api/review',
          {
            action: 'replace_review_body',
            prUrl,
            reviewId: 7,
            commentBodyUpdateFromOutbox: true,
            commentBody: postedBody,
          },
          await outbox.referencedIds(stored.markdown),
        );
        await outbox.processDue({
          uploadAttachment,
          executeWrite: async (requestPath, body) =>
            requestPath === '/api/comment'
              ? handleComment({ ...context, attachmentOutbox: outbox }, body)
              : requestPath === '/api/review'
                ? handleReview({ ...context, attachmentOutbox: outbox }, body)
                : handleIssueBodyUpdate(
                    { ...context, attachmentOutbox: outbox },
                    body,
                  ),
        });
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 41 },
          `before\n${markdown}\nafter`,
        );
        expect(
          issueRepository.updatePullRequestReviewBody,
        ).toHaveBeenCalledWith(prUrl, 7, `before\n${markdown}\nafter`);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('replaces an inline review comment when upload settles during posting', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-inline-settle-'),
      );
      const prUrl = 'https://github.com/o/r/pull/1';
      const markdown =
        '![image.png](https://github.com/user-attachments/image)';
      let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
      const uploadAttachment = jest.fn(
        () =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      try {
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: prUrl,
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          uploadAttachment,
        );
        issueRepository.createPullRequestReviewComment.mockImplementation(
          async () => {
            resolveUpload([
              { fileName: 'image.png', status: 'uploaded', markdown },
            ]);
            await waitForPersistedAttachmentMarkdown(directory, markdown);
            return { kind: 'review', id: 41 };
          },
        );
        await handleReviewComment(
          { ...context, attachmentOutbox: outbox },
          {
            pjcode: 'acme',
            url: prUrl,
            path: 'src/index.ts',
            line: 3,
            side: 'RIGHT',
            body: stored.markdown,
          },
        );
        issueRepository.listPullRequestReviewComments.mockResolvedValue([
          {
            id: 41,
            path: 'src/index.ts',
            line: 3,
            side: 'RIGHT',
            body: stored.markdown,
            createdAt: new Date(0),
          },
        ]);
        await outbox.processDue({
          uploadAttachment,
          executeWrite: async (requestPath, body) =>
            requestPath === '/api/comment'
              ? handleComment({ ...context, attachmentOutbox: outbox }, body)
              : requestPath === '/api/review'
                ? handleReview({ ...context, attachmentOutbox: outbox }, body)
                : handleIssueBodyUpdate(
                    { ...context, attachmentOutbox: outbox },
                    body,
                  ),
        });
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 41 },
          markdown,
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('replaces a triage comment when upload settles during posting', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-triage-settle-'),
      );
      const url = 'https://github.com/o/r/issues/1';
      const markdown =
        '![image.png](https://github.com/user-attachments/image)';
      let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
      const uploadAttachment = jest.fn(
        () =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      try {
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: url,
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          uploadAttachment,
        );
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          org: 'o',
          repo: 'r',
          number: 1,
          url,
        });
        issueRepository.createCommentByUrl.mockImplementation(
          async (_url, body) => {
            resolveUpload([
              { fileName: 'image.png', status: 'uploaded', markdown },
            ]);
            await waitForPersistedAttachmentMarkdown(directory, markdown);
            return { id: 41, author: 'user', body, createdAt: new Date(0) };
          },
        );
        await handleTriage(
          { ...context, attachmentOutbox: outbox },
          {
            pjcode: 'acme',
            action: 'close',
            actionId: 'triage-settle',
            issueUrl: url,
            projectItemId: 'PVTI_pin_close_issue',
            commentBody: stored.markdown,
          },
        );
        issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          {
            id: 41,
            body: stored.markdown,
            author: 'user',
            createdAt: new Date(0),
          },
        ]);
        await outbox.processDue({
          uploadAttachment,
          executeWrite: async (requestPath, body) =>
            requestPath === '/api/triage'
              ? handleTriage({ ...context, attachmentOutbox: outbox }, body)
              : requestPath === '/api/comment'
                ? handleComment({ ...context, attachmentOutbox: outbox }, body)
                : requestPath === '/api/review'
                  ? handleReview({ ...context, attachmentOutbox: outbox }, body)
                  : handleIssueBodyUpdate(
                      { ...context, attachmentOutbox: outbox },
                      body,
                    ),
        });
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 41 },
          markdown,
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('replaces the body of a recovered issue whose creation was pending', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-recovered-issue-'),
      );
      const url = 'https://github.com/o/r/issues/42';
      const markdown =
        '![image.png](https://github.com/user-attachments/image)';
      const uploadAttachment = jest
        .fn()
        .mockResolvedValue([
          { fileName: 'image.png', status: 'uploaded' as const, markdown },
        ]);
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      try {
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: url,
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          uploadAttachment,
        );
        await waitForPersistedAttachmentMarkdown(directory, markdown);
        const postedBody = `before\n${stored.markdown}\nafter`;
        const recoveredIssue = {
          ...issue,
          org: 'o',
          repo: 'r',
          number: 42,
          url,
          body: postedBody,
        };
        issueRepository.getIssueByUrl.mockResolvedValue(recoveredIssue);
        issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(
          recoveredIssue,
        );
        issueRepository.updateIssueBody.mockResolvedValue(undefined);
        const actionId = 'recovered-issue-attachment';
        const recordedAtMs = Date.now();
        consoleActionResultStore.writeConsoleActionRecord(
          baseDir,
          actionId,
          {
            statusCode: 500,
            body: {
              ok: false,
              issueCreationPending: true,
              issueUrl: url,
              effectiveTitle: 'Recovered task',
              createdFrom: 'o/r',
              assignee: 'user',
            },
            recordedAtMs,
          },
          recordedAtMs,
        );
        issueRepository.get.mockResolvedValue(recoveredIssue);
        const recoveredContext = {
          ...context,
          attachmentOutbox: outbox,
        };
        const response = await handleCreateIssue(recoveredContext, {
          actionId,
          pjcode: 'acme',
          title: 'Recovered task',
          storyName: '',
          nameWithOwner: 'o/r',
          body: postedBody,
        });
        expect(response.statusCode).toBe(200);
        await outbox.processDue({
          uploadAttachment,
          executeWrite: async (requestPath, body) =>
            requestPath === '/api/issuebody'
              ? handleIssueBodyUpdate(
                  { ...recoveredContext, attachmentOutbox: outbox },
                  body,
                )
              : requestPath === '/api/comment'
                ? handleComment(
                    { ...recoveredContext, attachmentOutbox: outbox },
                    body,
                  )
                : handleReview(
                    { ...recoveredContext, attachmentOutbox: outbox },
                    body,
                  ),
        });
        expect(issueRepository.updateIssueBody).toHaveBeenCalledWith(
          recoveredIssue,
          `before\n${markdown}\nafter`,
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    const pendingUpload = async (
      outbox: ConsoleAttachmentOutbox,
      url: string,
    ) =>
      outbox.storeUpload(
        {
          issueOrPullRequestUrl: url,
          fileName: 'image.png',
          content: new Uint8Array([1]),
        },
        jest.fn(() => new Promise<IssueAttachmentUploadResult[]>(() => {})),
      );

    const uploadedImage = async (
      directory: string,
      url: string,
    ): Promise<{
      outbox: ConsoleAttachmentOutbox;
      pending: string;
      markdown: string;
    }> => {
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const markdown =
        '![image.png](https://github.com/user-attachments/image)';
      const stored = await outbox.storeUpload(
        {
          issueOrPullRequestUrl: url,
          fileName: 'image.png',
          content: new Uint8Array([1]),
        },
        jest
          .fn()
          .mockResolvedValue([
            { fileName: 'image.png', status: 'uploaded' as const, markdown },
          ]),
      );
      await waitForPersistedAttachmentMarkdown(directory, markdown);
      return { outbox, pending: stored.markdown, markdown };
    };

    it.each(['issue', 'review'] as const)(
      'sends the finished image to /api/issuecommentbody with kind %s',
      async (commentKind) => {
        const directory = fs.mkdtempSync(
          path.join(os.tmpdir(), 'console-issue-comment-body-uploaded-'),
        );
        const issueUrl = 'https://github.com/o/r/issues/1';
        try {
          const { outbox, pending, markdown } = await uploadedImage(
            directory,
            issueUrl,
          );
          const issueForComment = {
            ...issue,
            org: 'o',
            repo: 'r',
            number: 1,
            url: issueUrl,
          };
          issueRepository.getIssueByUrl.mockResolvedValue(issueForComment);
          issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
            { id: 41, body: pending, author: 'user', createdAt: new Date(0) },
          ]);
          issueRepository.listPullRequestReviewComments.mockResolvedValue([
            {
              id: 41,
              path: 'src/index.ts',
              line: 3,
              side: 'RIGHT',
              body: pending,
              createdAt: new Date(0),
            },
          ]);
          await handleIssueCommentBodyUpdate(
            { ...context, attachmentOutbox: outbox },
            { issueUrl, commentId: 41, commentKind, body: pending },
          );
          expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
            { org: 'o', repo: 'r', commentId: 41 },
            markdown,
          );
        } finally {
          fs.rmSync(directory, { recursive: true, force: true });
        }
      },
    );

    it('sends the finished image to the inline review comment endpoint', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-review-comment-uploaded-'),
      );
      const url = 'https://github.com/o/r/pull/1';
      try {
        const { outbox, pending, markdown } = await uploadedImage(
          directory,
          url,
        );
        issueRepository.createPullRequestReviewComment.mockResolvedValue({
          kind: 'review',
          id: 41,
        });
        await handleReviewComment(
          { ...context, attachmentOutbox: outbox },
          {
            pjcode: 'acme',
            url,
            path: 'src/index.ts',
            line: 3,
            side: 'RIGHT',
            body: pending,
          },
        );
        expect(
          issueRepository.createPullRequestReviewComment,
        ).toHaveBeenCalledWith(url, 'src/index.ts', 3, 'RIGHT', markdown);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('sends the finished image to /api/comment when updating a review comment', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-review-comment-body-uploaded-'),
      );
      const issueUrl = 'https://github.com/o/r/pull/1';
      try {
        const { outbox, pending, markdown } = await uploadedImage(
          directory,
          issueUrl,
        );
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          org: 'o',
          repo: 'r',
          number: 1,
          url: issueUrl,
        });
        issueRepository.listPullRequestReviewComments.mockResolvedValue([
          {
            id: 41,
            path: 'src/index.ts',
            line: 3,
            side: 'RIGHT',
            body: pending,
            createdAt: new Date(0),
          },
        ]);
        await handleComment(
          { ...context, attachmentOutbox: outbox },
          {
            pjcode: 'acme',
            issueUrl,
            commentId: 41,
            commentKind: 'review',
            body: pending,
          },
        );
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 41 },
          markdown,
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it.each([
      { action: 'close', changedFilePath: undefined },
      { action: 'unnecessary', changedFilePath: undefined },
      { action: 'request_changes', changedFilePath: 'src/index.ts' },
      { action: 'request_changes', changedFilePath: undefined },
    ] as const)(
      'sends the finished image to /api/review for $action ($changedFilePath)',
      async ({ action, changedFilePath }) => {
        const directory = fs.mkdtempSync(
          path.join(os.tmpdir(), 'console-review-uploaded-'),
        );
        const prUrl = 'https://github.com/o/r/pull/1';
        const issueUrl = 'https://github.com/o/r/issues/1';
        const projectItemId = `PVTI_uploaded_${action}_${changedFilePath ?? 'issue'}`;
        try {
          const { outbox, pending, markdown } = await uploadedImage(
            directory,
            prUrl,
          );
          issueRepository.getAllIssues.mockResolvedValue({
            issues: [
              projectItemFor(
                projectItemId,
                action === 'unnecessary' ? issueUrl : prUrl,
                action !== 'unnecessary',
              ),
            ],
            project,
            cacheUsed: false,
          });
          issueRepository.getIssueByUrl.mockResolvedValue({
            ...issue,
            org: 'o',
            repo: 'r',
            number: 1,
            url: issueUrl,
            labels: [],
          });
          issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
            ...issue,
            org: 'o',
            repo: 'r',
            number: 1,
            url: issueUrl,
            labels: [],
          });
          issueRepository.requestChangesWithInlineComment.mockResolvedValue(
            changedFilePath
              ? [{ kind: 'review', id: 41 }]
              : [{ kind: 'issue', id: 42 }],
          );
          issueRepository.findRelatedOpenPRs.mockResolvedValue([
            {
              url: prUrl,
              branchName: null,
              createdAt: new Date(0),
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
            },
          ]);
          const response = await handleReview(
            { ...context, attachmentOutbox: outbox },
            {
              pjcode: 'acme',
              action,
              actionId: `uploaded-${action}-${changedFilePath ?? 'issue'}`,
              prUrl,
              issueUrl: action === 'unnecessary' ? issueUrl : undefined,
              projectItemId,
              commentBody: pending,
              ...(changedFilePath === undefined
                ? {}
                : { changedFilePath, line: 3, side: 'RIGHT' }),
            },
          );
          expect(response.statusCode).toBe(200);
          if (action === 'request_changes')
            expect(
              issueRepository.requestChangesWithInlineComment,
            ).toHaveBeenCalledWith(
              prUrl,
              changedFilePath ?? null,
              markdown,
              changedFilePath ? { line: 3, side: 'RIGHT' } : null,
            );
          else
            expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
              prUrl,
              markdown,
            );
        } finally {
          fs.rmSync(directory, { recursive: true, force: true });
        }
      },
    );

    it.each([
      { action: 'close', close: 'completed' },
      { action: 'close_not_planned', close: 'not_planned' },
      { action: 'set_status', close: undefined },
    ] as const)(
      'sends the finished image to /api/triage for $action',
      async ({ action, close }) => {
        const directory = fs.mkdtempSync(
          path.join(os.tmpdir(), 'console-triage-uploaded-'),
        );
        const url = 'https://github.com/o/r/issues/1';
        try {
          const { outbox, pending, markdown } = await uploadedImage(
            directory,
            url,
          );
          if (action === 'set_status')
            issueRepository.getIssueByUrl.mockResolvedValue({
              ...issue,
              status: 'Todo',
            });
          const response = await handleTriage(
            { ...context, attachmentOutbox: outbox },
            {
              pjcode: 'acme',
              action,
              issueUrl: url,
              projectItemId:
                action === 'set_status'
                  ? 'PVTI_status_only'
                  : 'PVTI_close_contract',
              ...(action === 'set_status'
                ? {
                    statusName: 'Awaiting workspace',
                    expectedStatusName: 'Todo',
                  }
                : {}),
              commentBody: pending,
            },
          );
          expect(response.statusCode).toBe(200);
          expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
            url,
            markdown,
          );
          if (close !== undefined)
            expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
              url,
              close,
            );
        } finally {
          fs.rmSync(directory, { recursive: true, force: true });
        }
      },
    );

    it.each([
      { action: 'close', close: 'completed' },
      { action: 'close_not_planned', close: 'not_planned' },
    ] as const)(
      'sends triage %s text before attachment delivery',
      async ({ action, close }) => {
        const directory = fs.mkdtempSync(
          path.join(os.tmpdir(), 'console-triage-delivery-'),
        );
        const outbox = new ConsoleAttachmentOutbox({
          directory,
          inlineUploadWaitMs: 0,
        });
        const url = 'https://github.com/o/r/issues/1';
        try {
          const upload = await pendingUpload(outbox, url);
          issueRepository.createCommentByUrl.mockResolvedValue({
            id: 701,
            author: 'HiromiShikata',
            body: `text\n${upload.markdown}`,
            createdAt: new Date(0),
          });
          const response = await handleTriage(
            { ...context, attachmentOutbox: outbox },
            {
              pjcode: 'acme',
              action,
              issueUrl: url,
              projectItemId: 'PVTI_close_contract',
              commentBody: `text\n${upload.markdown}`,
            },
          );
          expect(response.statusCode).toBe(200);
          expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
          expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
            url,
            close,
          );
        } finally {
          fs.rmSync(directory, { recursive: true, force: true });
        }
      },
    );

    it('does not hold a review with a pending image when its project is unresolved', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-review-unresolved-project-'),
      );
      const attachmentOutbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const url = 'https://github.com/o/r/pull/1';
      try {
        const pending = await pendingUpload(attachmentOutbox, url);
        const unresolvedContext = {
          ...context,
          attachmentOutbox,
          resolveProject: async () => null,
        } satisfies ConsoleOperationContext;
        const withoutAttachment = await handleReview(unresolvedContext, {
          pjcode: 'acme',
          action: 'request_changes',
          prUrl: url,
          projectItemId: 'PVTI_unresolved_review',
        });
        const withAttachment = await handleReview(unresolvedContext, {
          pjcode: 'acme',
          action: 'request_changes',
          prUrl: url,
          projectItemId: 'PVTI_unresolved_review',
          commentBody: pending.markdown,
        });

        expect(withAttachment).toEqual(withoutAttachment);
        expect(
          (
            await fs.promises
              .readdir(path.join(directory, 'writes'))
              .catch(() => [])
          ).length,
        ).toBe(0);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('posts a pending review comment without creating a second comment', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-review-comment-delivery-'),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const url = 'https://github.com/o/r/pull/1';
      try {
        const upload = await pendingUpload(outbox, url);
        issueRepository.createPullRequestReviewComment.mockResolvedValue({
          kind: 'review',
          id: 601,
        });
        const response = await handleReviewComment(
          { ...context, attachmentOutbox: outbox },
          {
            pjcode: 'acme',
            url,
            path: 'src/index.ts',
            line: 3,
            side: 'RIGHT',
            body: upload.markdown,
          },
        );
        expect(response.statusCode).toBe(200);
        expect(
          issueRepository.createPullRequestReviewComment,
        ).toHaveBeenCalledTimes(1);
        expect(
          issueRepository.createPullRequestReviewComment,
        ).toHaveBeenCalledWith(
          url,
          'src/index.ts',
          3,
          'RIGHT',
          upload.markdown,
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it.each([
      { path: 'src/index.ts', line: 3, side: 'RIGHT' },
      { path: 'src/index.ts', line: undefined, side: undefined },
      { path: undefined, line: undefined, side: undefined },
    ])(
      'keeps request_changes target shape for %o',
      async ({ path: changedFilePath, line, side }) => {
        const url = 'https://github.com/o/r/pull/1';
        const targets: PostedTextTarget[] =
          changedFilePath && line && side
            ? [
                { kind: 'reviewSummary', id: 501 },
                { kind: 'review', id: 502 },
              ]
            : changedFilePath
              ? [
                  { kind: 'reviewSummary', id: 501 },
                  { kind: 'review', id: 502 },
                ]
              : [{ kind: 'issue', id: 503 }];
        issueRepository.requestChangesWithInlineComment.mockResolvedValue(
          targets,
        );
        const result = await issueRepository.requestChangesWithInlineComment(
          url,
          changedFilePath ?? null,
          'text',
          line && (side === 'LEFT' || side === 'RIGHT') ? { line, side } : null,
        );
        expect(result).toEqual(targets);
        expect(
          issueRepository.requestChangesWithInlineComment,
        ).toHaveBeenCalledTimes(1);
      },
    );

    it('keeps an already uploaded image out of the deferred rewrite queue', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-uploaded-delivery-'),
      );
      const upload = jest.fn().mockResolvedValue([
        {
          fileName: 'image.png',
          status: 'uploaded' as const,
          markdown: '![image](https://github.com/user-attachments/image)',
        },
      ]);
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      try {
        const uploaded = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: 'https://github.com/o/r/issues/1',
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          upload,
        );
        await waitForPersistedAttachmentMarkdown(
          directory,
          '![image](https://github.com/user-attachments/image)',
        );
        expect(uploaded.uploaded).toBe(false);
        const [recordFile] = await fs.promises.readdir(
          path.join(directory, 'attachments'),
        );
        if (recordFile === undefined)
          throw new Error('attachment record missing');
        expect(
          await outbox.markdownFor(recordFile.replace(/\.json$/, '')),
        ).toBe('![image](https://github.com/user-attachments/image)');
        await outbox.processDue({
          uploadAttachment: upload,
          executeWrite: jest.fn(),
        });
        expect(upload).toHaveBeenCalledTimes(1);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('delivers a persisted triage write through the real handler after a restart', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-triage-restart-real-handler-'),
      );
      const first = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const pendingUpload = jest.fn(
        () => new Promise<IssueAttachmentUploadResult[]>(() => {}),
      );
      try {
        const stored = await first.storeUpload(
          {
            issueOrPullRequestUrl: 'https://github.com/o/r/issues/1',
            fileName: 'a.txt',
            content: new Uint8Array([1]),
          },
          pendingUpload,
        );
        const attachmentId = (await first.referencedIds(stored.markdown))[0];
        if (attachmentId === undefined)
          throw new Error('attachment id missing');
        await first.deferWrite(
          '/api/triage',
          {
            pjcode: 'acme',
            action: 'close',
            issueUrl: 'https://github.com/o/r/issues/1',
            projectItemId: 'PVTI_close_contract',
            commentBody: `[a.txt](server-attachment:${attachmentId})`,
          },
          [attachmentId],
        );

        const restarted = new ConsoleAttachmentOutbox({ directory });
        const upload = jest.fn().mockResolvedValue([
          {
            fileName: 'a.txt',
            status: 'uploaded' as const,
            markdown: '[a.txt](https://github.com/user-attachments/a)',
          },
        ]);
        issueRepository.createCommentByUrl.mockResolvedValue({
          id: 901,
          author: 'authenticated-user',
          body: '',
          createdAt: new Date(0),
        });
        const write = jest.fn(
          async (requestPath: string, body: Record<string, unknown>) => {
            if (requestPath !== '/api/triage')
              throw new Error(`unexpected request path: ${requestPath}`);
            return handleTriage(
              { ...context, attachmentOutbox: restarted },
              body,
            );
          },
        );
        await restarted.processDue({
          uploadAttachment: upload,
          executeWrite: write,
        });

        expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
          'https://github.com/o/r/issues/1',
          '[a.txt](https://github.com/user-attachments/a)',
        );
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });
  });

  const contextForProject = (
    nextProject: Project,
  ): ConsoleOperationContext => ({
    resolveIssueRepository: () => issueRepository,
    resolveProject: async (pjcode: string) =>
      pjcode === 'acme' ? { pjcode, project: nextProject } : null,
    isPjcodeConfigured: (pjcode: string) => pjcode === 'acme',
    isRepositoryConfigured: () => true,
    consoleDataOutputDir: baseDir,
    issueAttachmentRepository: null,
    resolveProjectRepository: null,
    invalidateProject: null,
    updateProjectCacheEntry: null,
    patchItemIntoQueuedTab: null,
    resolveWorkflowProjectBinding: null,
    workflowRepositoryNameWithOwner: null,
  });

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  const expectRecordedAcrossTabs = (projectItemId: string): void => {
    for (const tab of CONSOLE_DONE_TAB_NAMES) {
      expect(readDoneProjectItemIds(baseDir, 'acme', tab)).toContain(
        projectItemId,
      );
    }
  };

  const expectRecordedOnlyIn = (
    projectItemId: string,
    recordedTabs: string[],
  ): void => {
    for (const tab of CONSOLE_DONE_TAB_NAMES) {
      if (recordedTabs.includes(tab)) {
        expect(readDoneProjectItemIds(baseDir, 'acme', tab)).toContain(
          projectItemId,
        );
        continue;
      }
      expect(readDoneProjectItemIds(baseDir, 'acme', tab)).not.toContain(
        projectItemId,
      );
    }
  };

  describe('handleReview', () => {
    it('includes an automatic-pending signal when the elapsed comment has failed', async () => {
      issueRepository.createCommentByUrl.mockRejectedValue(
        new Error('temporary failure'),
      );
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        actionId: 'elapsed-comment-pending-signal',
        prUrl: 'https://github.com/HiromiShikata/r/pull/1',
        projectItemId: 'PVTI_elapsed_totally_wrong',
        openedToActionMs: 192_000,
        elapsedAction: 'close',
      });
      expect(response.body).toMatchObject({
        elapsedCommentFailed: true,
        elapsedCommentPending: true,
      });
    });

    it('resumes a stored elapsed-comment retry after an in-memory restart', async () => {
      jest.useFakeTimers();
      const actionId = 'elapsed-comment-resume-1';
      const itemUrl = 'https://github.com/HiromiShikata/r/issues/1';
      const elapsedAction = { openedToActionMs: 192_000, action: 'close' };
      const nowMs = 1_700_000_000_000;
      jest.setSystemTime(nowMs);
      issueRepository.createCommentByUrl.mockResolvedValue({
        id: 1,
        author: 'HiromiShikata',
        body: formatConsoleElapsedTimeLine(elapsedAction),
        createdAt: new Date(nowMs),
      });
      consoleActionResultStore.writeConsoleActionRecord(
        baseDir,
        actionId,
        {
          recordedAtMs: nowMs,
          statusCode: 200,
          body: {
            ok: true,
            elapsedCommentFailed: true,
            elapsedCommentRetry: { itemUrl, elapsedAction },
          },
        },
        nowMs,
      );
      try {
        jest.clearAllTimers();
        expect(resumeConsoleElapsedCommentRetries(context, nowMs)).toBe(1);
        await jest.advanceTimersByTimeAsync(30_000);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
          itemUrl,
          formatConsoleElapsedTimeLine(elapsedAction),
        );
        expect(
          consoleActionResultStore.readConsoleActionRecords(
            baseDir,
            nowMs + 30_000,
          )[actionId].body,
        ).toMatchObject({ elapsedCommentPosted: true });
      } finally {
        jest.useRealTimers();
      }
    });

    it('uses the persisted attempt stage and skips records that are not due', async () => {
      jest.useFakeTimers();
      const nowMs = 1_700_000_000_000;
      jest.setSystemTime(nowMs);
      const retry = {
        itemUrl: 'https://github.com/HiromiShikata/r/issues/2',
        elapsedAction: { openedToActionMs: 1, action: 'close' },
      };
      consoleActionResultStore.writeConsoleActionRecord(
        baseDir,
        'due',
        {
          recordedAtMs: nowMs - 700_000,
          statusCode: 200,
          body: {
            elapsedCommentFailed: true,
            elapsedCommentRetry: retry,
            elapsedCommentRetryAttempt: 2,
          },
        },
        nowMs,
      );
      consoleActionResultStore.writeConsoleActionRecord(
        baseDir,
        'future',
        {
          recordedAtMs: nowMs - 100_000,
          statusCode: 200,
          body: {
            elapsedCommentFailed: true,
            elapsedCommentRetry: retry,
            elapsedCommentRetryAttempt: 2,
          },
        },
        nowMs,
      );
      try {
        expect(resumeConsoleElapsedCommentRetries(context, nowMs)).toBe(2);
        await jest.advanceTimersByTimeAsync(0);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(499_999);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      ['already posted', { elapsedCommentPosted: true }],
      ['past all retry stages', { elapsedCommentRetryAttempt: 5 }],
    ])('does not resume a %s record', async (_name, extraBody) => {
      const retry = {
        itemUrl: 'https://github.com/HiromiShikata/r/issues/3',
        elapsedAction: { openedToActionMs: 1, action: 'close' },
      };
      consoleActionResultStore.writeConsoleActionRecord(
        baseDir,
        _name,
        {
          recordedAtMs: Date.now(),
          statusCode: 200,
          body: {
            elapsedCommentFailed: true,
            elapsedCommentRetry: retry,
            ...extraBody,
          },
        },
        Date.now(),
      );
      expect(resumeConsoleElapsedCommentRetries(context, Date.now())).toBe(0);
    });

    it('persists an incremented attempt after an automatic retry fails', async () => {
      jest.useFakeTimers();
      const nowMs = 1_700_000_000_000;
      jest.setSystemTime(nowMs);
      issueRepository.createCommentByUrl.mockRejectedValue(
        new Error('still down'),
      );
      const actionId = 'elapsed-comment-resume-failure';
      consoleActionResultStore.writeConsoleActionRecord(
        baseDir,
        actionId,
        {
          recordedAtMs: nowMs,
          statusCode: 200,
          body: {
            elapsedCommentFailed: true,
            elapsedCommentRetry: {
              itemUrl: 'https://github.com/HiromiShikata/r/issues/4',
              elapsedAction: { openedToActionMs: 1, action: 'close' },
            },
          },
        },
        nowMs,
      );
      try {
        resumeConsoleElapsedCommentRetries(context, nowMs);
        await jest.advanceTimersByTimeAsync(30_000);
        const record = consoleActionResultStore.readConsoleActionRecords(
          baseDir,
          nowMs + 30_000,
        )[actionId];
        expect(record.body.elapsedCommentRetryAttempt).toBe(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('retries a failed elapsed comment and retries only that comment on resend', async () => {
      const actionId = 'elapsed-comment-retry-1';
      issueRepository.createCommentByUrl
        .mockRejectedValueOnce(new Error('temporary failure'))
        .mockRejectedValueOnce(new Error('temporary failure'))
        .mockResolvedValueOnce({
          id: 1,
          author: 'HiromiShikata',
          body: '',
          createdAt: new Date(0),
        });
      const body = {
        pjcode: 'acme',
        action: 'close',
        actionId,
        prUrl: 'https://github.com/HiromiShikata/r/pull/1',
        projectItemId: 'PVTI_elapsed_totally_wrong',
        openedToActionMs: 192_000,
        elapsedAction: 'totally_wrong',
      };
      const operation = (attemptContext: ConsoleOperationContext) =>
        handleReview(attemptContext, body);
      const first = await runConsoleOperationOnce(context, actionId, operation);
      const second = await runConsoleOperationOnce(
        context,
        actionId,
        operation,
      );

      expect(first?.body).toMatchObject({
        ok: true,
        elapsedCommentFailed: true,
      });
      expect(second?.body).toMatchObject({ ok: true });
      expect(issueRepository.closePullRequest).toHaveBeenCalledTimes(1);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(3);
      expect(issueRepository.createCommentByUrl).toHaveBeenLastCalledWith(
        'https://github.com/HiromiShikata/r/pull/1',
        formatConsoleElapsedTimeLine({
          openedToActionMs: 192_000,
          action: 'totally_wrong',
        }),
      );
    });

    it('automatically retries a failed elapsed comment without a resend request', async () => {
      jest.useFakeTimers();
      try {
        issueRepository.createCommentByUrl
          .mockRejectedValueOnce(new Error('temporary failure'))
          .mockRejectedValueOnce(new Error('temporary failure'))
          .mockResolvedValueOnce({
            id: 1,
            author: 'HiromiShikata',
            body: '',
            createdAt: new Date(0),
          });
        const actionId = 'elapsed-comment-auto-retry-1';
        const body = {
          pjcode: 'acme',
          action: 'close',
          actionId,
          prUrl: 'https://github.com/HiromiShikata/r/pull/1',
          projectItemId: 'PVTI_elapsed_totally_wrong',
          openedToActionMs: 192_000,
          elapsedAction: 'close',
        };
        await runConsoleOperationOnce(context, actionId, (attemptContext) =>
          handleReview(attemptContext, body),
        );
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(29_999);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(1);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(3);
        await jest.runOnlyPendingTimersAsync();
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });

    describe('elapsed-comment retry scheduling', () => {
      const nowMs = 1_700_000_000_000;
      const itemUrl = 'https://github.com/HiromiShikata/r/issues/9';
      const elapsedAction = { openedToActionMs: 192_000, action: 'close' };
      const postedComment = {
        id: 1,
        author: 'HiromiShikata',
        body: '',
        createdAt: new Date(0),
      };

      const storeFailedRecord = (
        actionId: string,
        recordedAtMs: number,
        attempt: number,
      ): void => {
        consoleActionResultStore.writeConsoleActionRecord(
          baseDir,
          actionId,
          {
            recordedAtMs,
            statusCode: 200,
            body: {
              ok: true,
              elapsedCommentFailed: true,
              elapsedCommentRetry: { itemUrl, elapsedAction },
              elapsedCommentRetryAttempt: attempt,
            },
          },
          nowMs,
        );
      };

      beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(nowMs);
      });

      afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
      });

      it('waits only the remaining delay since the record was stored for the elapsed comment retry', async () => {
        issueRepository.createCommentByUrl.mockResolvedValue(postedComment);
        storeFailedRecord('elapsed-remaining-delay', nowMs - 20_000, 0);

        resumeConsoleElapsedCommentRetries(context, nowMs);
        await jest.advanceTimersByTimeAsync(9_999);
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      });

      it('keeps the elapsed comment retry chain going after an automatic retry fails and stops after success', async () => {
        const actionId = 'elapsed-chain-continues';
        issueRepository.createCommentByUrl.mockRejectedValue(
          new Error('still down'),
        );
        storeFailedRecord(actionId, nowMs, 0);

        resumeConsoleElapsedCommentRetries(context, nowMs);
        await jest.advanceTimersByTimeAsync(30_000);
        const callsAfterFirstRetry =
          issueRepository.createCommentByUrl.mock.calls.length;
        const afterFirstRetry =
          consoleActionResultStore.readConsoleActionRecords(
            baseDir,
            Date.now(),
          )[actionId];
        expect(afterFirstRetry.body).toMatchObject({
          elapsedCommentFailed: true,
          elapsedCommentRetryAttempt: 1,
        });

        await jest.advanceTimersByTimeAsync(120_000);
        expect(
          issueRepository.createCommentByUrl.mock.calls.length,
        ).toBeGreaterThan(callsAfterFirstRetry);

        issueRepository.createCommentByUrl.mockResolvedValue(postedComment);
        await jest.advanceTimersByTimeAsync(600_000);
        const afterSuccess = consoleActionResultStore.readConsoleActionRecords(
          baseDir,
          Date.now(),
        )[actionId];
        expect(afterSuccess.body).toMatchObject({ elapsedCommentPosted: true });

        const callsAfterSuccess =
          issueRepository.createCommentByUrl.mock.calls.length;
        await jest.advanceTimersByTimeAsync(7_200_000);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(
          callsAfterSuccess,
        );
      });

      it('posts exactly one elapsed comment when the stored retries are resumed twice', async () => {
        issueRepository.createCommentByUrl.mockResolvedValue(postedComment);
        storeFailedRecord('elapsed-resume-twice', nowMs, 0);

        resumeConsoleElapsedCommentRetries(context, nowMs);
        resumeConsoleElapsedCommentRetries(context, nowMs);
        await jest.advanceTimersByTimeAsync(30_000);
        await jest.advanceTimersByTimeAsync(7_200_000);

        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      });

      it('leaves exactly one pending elapsed comment retry when the client resends the same action', async () => {
        const actionId = 'elapsed-resend-pending-timer';
        const body = {
          pjcode: 'acme',
          action: 'close',
          actionId,
          prUrl: 'https://github.com/HiromiShikata/r/pull/1',
          projectItemId: 'PVTI_elapsed_totally_wrong',
          openedToActionMs: 192_000,
          elapsedAction: 'close',
        };
        const operation = (attemptContext: ConsoleOperationContext) =>
          handleReview(attemptContext, body);
        issueRepository.createCommentByUrl
          .mockRejectedValueOnce(new Error('temporary failure'))
          .mockRejectedValueOnce(new Error('temporary failure'))
          .mockResolvedValue(postedComment);

        await runConsoleOperationOnce(context, actionId, operation);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(2);
        await runConsoleOperationOnce(context, actionId, operation);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(3);

        await jest.advanceTimersByTimeAsync(7_200_000);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(3);
      });
    });

    it.each([
      {
        name: 'triage close',
        kind: 'triage',
        body: {
          pjcode: 'acme',
          action: 'close',
          issueUrl: 'https://github.com/HiromiShikata/r/issues/1',
          projectItemId: 'PVTI_close',
          elapsedAction: 'close',
          openedToActionMs: 192_000,
        },
        itemUrl: 'https://github.com/HiromiShikata/r/issues/1',
        mainCallCount: (): number =>
          issueRepository.closeIssueByUrl.mock.calls.length,
      },
      {
        name: 'triage set_status',
        kind: 'triage',
        body: {
          pjcode: 'acme',
          action: 'set_status',
          issueUrl: 'https://github.com/HiromiShikata/r/issues/1',
          projectItemId: 'PVTI_status_only',
          statusName: 'Awaiting workspace',
          elapsedAction: 'set_status',
          openedToActionMs: 192_000,
        },
        itemUrl: 'https://github.com/HiromiShikata/r/issues/1',
        mainCallCount: (): number =>
          issueRepository.updateStatus.mock.calls.length,
      },
      {
        name: 'review close',
        kind: 'review',
        body: {
          pjcode: 'acme',
          action: 'close',
          prUrl: 'https://github.com/HiromiShikata/r/pull/1',
          projectItemId: 'PVTI_c',
          elapsedAction: 'close',
          openedToActionMs: 192_000,
        },
        itemUrl: 'https://github.com/HiromiShikata/r/pull/1',
        mainCallCount: (): number =>
          issueRepository.closePullRequest.mock.calls.length,
      },
      {
        name: 'review approve_and_merge',
        kind: 'review',
        body: {
          pjcode: 'acme',
          action: 'approve_and_merge',
          prUrl: 'https://github.com/HiromiShikata/r/pull/1',
          projectItemId: 'PVTI_a',
          elapsedAction: 'approve_and_merge',
          openedToActionMs: 192_000,
        },
        itemUrl: 'https://github.com/HiromiShikata/r/pull/1',
        mainCallCount: (): number =>
          issueRepository.mergePullRequest.mock.calls.length,
      },
    ])(
      '$name retries only the elapsed comment after the first request fails twice',
      async ({ name, kind, body, itemUrl, mainCallCount }) => {
        jest.clearAllMocks();
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          status: 'Todo',
        });
        issueRepository.getAllIssues.mockResolvedValueOnce({
          issues: [
            {
              ...issue,
              itemId: body.projectItemId,
              url: itemUrl,
              isPr: kind === 'review',
              status: 'Todo',
            },
          ],
          project,
          cacheUsed: false,
        });
        issueRepository.createCommentByUrl
          .mockReset()
          .mockRejectedValueOnce(new Error('elapsed comment rejected'))
          .mockRejectedValueOnce(new Error('elapsed comment rejected'))
          .mockResolvedValueOnce({
            id: 1,
            author: 'HiromiShikata',
            body: '',
            createdAt: new Date(0),
          });
        const actionId = `elapsed-comment-retry-${name}`;
        const actionBody = { ...body, actionId };
        const first =
          kind === 'triage'
            ? await handleTriage(context, actionBody)
            : await handleReview(context, actionBody);
        expect(
          consoleActionResultStore.readConsoleActionRecords(
            baseDir,
            Date.now(),
          )[actionId]?.body,
        ).toMatchObject({ elapsedCommentFailed: true });
        const second =
          kind === 'triage'
            ? await handleTriage(context, actionBody)
            : await handleReview(context, actionBody);

        expect(first.body).toMatchObject({
          ok: true,
          elapsedCommentFailed: true,
        });
        expect(second.body).toMatchObject({ ok: true });
        expect(second.body).not.toHaveProperty('elapsedCommentFailed');
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(3);
        expect(mainCallCount()).toBe(1);
      },
    );

    it('re-posts the elapsed comment on resend for a stored record flagged elapsedCommentFailed without retry data', async () => {
      const actionId = 'legacy-elapsed-comment-failed-1';
      expect(
        consoleActionResultStore.writeConsoleActionRecord(
          baseDir,
          actionId,
          {
            recordedAtMs: Date.now(),
            statusCode: 200,
            body: { ok: true, elapsedCommentFailed: true },
          },
          Date.now(),
        ),
      ).toBe(true);
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        status: 'Todo',
      });
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_c',
            url: 'https://github.com/HiromiShikata/r/pull/1',
            isPr: true,
            status: 'Todo',
          },
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.createCommentByUrl.mockReset().mockResolvedValue({
        id: 1,
        author: 'HiromiShikata',
        body: '',
        createdAt: new Date(0),
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        actionId,
        prUrl: 'https://github.com/HiromiShikata/r/pull/1',
        projectItemId: 'PVTI_c',
        openedToActionMs: 192_000,
        elapsedAction: 'close',
      });

      expect(response.body).toMatchObject({ ok: true });
      expect(response.body).not.toHaveProperty('duplicate');
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/HiromiShikata/r/pull/1',
        formatConsoleElapsedTimeLine({
          openedToActionMs: 192_000,
          action: 'close',
        }),
      );
    });

    it('does not repost the close comment when close fails and the action is retried', async () => {
      const actionId = 'review-close-retry-1';
      issueRepository.closePullRequest
        .mockRejectedValueOnce(new Error('close failed'))
        .mockResolvedValueOnce(undefined);
      const body = {
        pjcode: 'acme',
        action: 'close',
        actionId,
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_c',
        commentBody: 'closing',
      };
      const operation = (attemptContext: ConsoleOperationContext) =>
        handleReview(attemptContext, body);
      const first = await runConsoleOperationOnce(context, actionId, operation);
      const second = await runConsoleOperationOnce(
        context,
        actionId,
        operation,
      );

      expect(first?.statusCode).not.toBe(200);
      expect(first?.body).toMatchObject({ commentPosted: true });
      expect(second?.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.closePullRequest).toHaveBeenCalledTimes(2);
    });

    it('does not repost the triage close comment when closing the pull request fails and the action is retried', async () => {
      const actionId = 'triage-close-retry-1';
      issueRepository.closePullRequest
        .mockRejectedValueOnce(new Error('close failed'))
        .mockResolvedValueOnce(undefined);
      const body = {
        pjcode: 'acme',
        action: 'close',
        actionId,
        issueUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_c',
        commentBody: 'closing',
      };
      const operation = (attemptContext: ConsoleOperationContext) =>
        handleTriage(attemptContext, body);
      const first = await runConsoleOperationOnce(context, actionId, operation);
      const second = await runConsoleOperationOnce(
        context,
        actionId,
        operation,
      );

      expect(first?.statusCode).not.toBe(200);
      expect(first?.body).toMatchObject({ commentPosted: true });
      expect(second?.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.closePullRequest).toHaveBeenCalledTimes(2);
    });

    it('does not approve or merge again when status update fails after merge', async () => {
      const actionId = 'review-merge-retry-1';
      issueRepository.updateStatus
        .mockRejectedValueOnce(new Error('status failed'))
        .mockResolvedValueOnce(undefined);
      const body = {
        pjcode: 'acme',
        action: 'approve_and_merge',
        actionId,
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_a',
      };
      const operation = (attemptContext: ConsoleOperationContext) =>
        handleReview(attemptContext, body);
      const first = await runConsoleOperationOnce(context, actionId, operation);
      const second = await runConsoleOperationOnce(
        context,
        actionId,
        operation,
      );

      expect(first?.statusCode).not.toBe(200);
      expect(first?.body).toMatchObject({ merged: true });
      expect(second?.statusCode).toBe(200);
      expect(issueRepository.approvePullRequest).toHaveBeenCalledTimes(1);
      expect(issueRepository.mergePullRequest).toHaveBeenCalledTimes(1);
      expect(issueRepository.updateStatus).toHaveBeenCalledTimes(2);
    });

    it('writes a status without an owner-seen status inside the cached status context', async () => {
      const prUrl = 'https://github.com/o/r/pull/1';
      issueRepository.readCachedIssues.mockResolvedValue({
        issues: [
          { ...issue, url: 'https://github.com/o/r/issues/9', status: 'Other' },
          { ...issue, url: prUrl, status: 'In Review' },
        ],
        lastFetchedAt: '2026-10-25T00:00:00.000Z',
      });
      const observed: Array<{
        hasContext: boolean;
        expectedStatusName: string | null;
      }> = [];
      issueRepository.updateStatus.mockImplementation(async () => {
        observed.push({
          hasContext: hasExpectedStatusNameContext(),
          expectedStatusName: currentExpectedStatusName(),
        });
      });

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        actionId: 'review-cached-status-context',
        prUrl,
        projectItemId: 'PVTI_a',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.readCachedIssues).toHaveBeenCalledWith(project.id);
      expect(observed).toEqual([
        { hasContext: true, expectedStatusName: 'In Review' },
      ]);
    });

    it('writes a status for a cached issue without a status with no owner-seen status', async () => {
      const prUrl = 'https://github.com/o/r/pull/1';
      issueRepository.readCachedIssues.mockResolvedValue({
        issues: [{ ...issue, url: prUrl, status: null }],
        lastFetchedAt: '2026-10-25T00:00:00.000Z',
      });
      const observed: Array<{
        hasContext: boolean;
        expectedStatusName: string | null;
      }> = [];
      issueRepository.updateStatus.mockImplementation(async () => {
        observed.push({
          hasContext: hasExpectedStatusNameContext(),
          expectedStatusName: currentExpectedStatusName(),
        });
      });

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        actionId: 'review-null-cached-status-context',
        prUrl,
        projectItemId: 'PVTI_a',
      });

      expect(response.statusCode).toBe(200);
      expect(observed).toEqual([
        { hasContext: false, expectedStatusName: null },
      ]);
    });

    it('writes a status with no owner-seen status when the cache does not know the issue', async () => {
      const cases: Array<{
        name: string;
        cached: Awaited<ReturnType<IssueRepository['readCachedIssues']>>;
      }> = [
        {
          name: 'issue absent from cache',
          cached: {
            issues: [
              {
                ...issue,
                url: 'https://github.com/o/r/issues/9',
                status: 'Other',
              },
            ],
            lastFetchedAt: '2026-10-25T00:00:00.000Z',
          },
        },
        { name: 'cache read returns null', cached: null },
      ];
      for (const testCase of cases) {
        issueRepository.readCachedIssues.mockResolvedValue(testCase.cached);
        const observed: Array<{
          hasContext: boolean;
          expectedStatusName: string | null;
        }> = [];
        issueRepository.updateStatus.mockReset();
        issueRepository.updateStatus.mockImplementation(async () => {
          observed.push({
            hasContext: hasExpectedStatusNameContext(),
            expectedStatusName: currentExpectedStatusName(),
          });
        });

        const response = await handleReview(context, {
          pjcode: 'acme',
          action: 'approve_and_merge',
          actionId: `review-unknown-cache-${testCase.name}`,
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_a',
        });

        expect([testCase.name, response.statusCode, observed]).toEqual([
          testCase.name,
          200,
          [{ hasContext: false, expectedStatusName: null }],
        ]);
      }
    });
    const reviewProjectItemIds = [
      'PVTI_a',
      'PVTI_b',
      'PVTI_c',
      'PVTI_c_totally_wrong',
      'PVTI_elapsed_totally_wrong',
      'PVTI_row5_review',
      'PVTI_review_already_target',
      'PVTI_unnecessary',
      'PVTI_elapsed_unnecessary',
      'PVTI_unnecessary_issue_comment',
      'PVTI_unnecessary_dup',
      'PVTI_unnecessary_missing',
      'PVTI_resolver',
      'PVTI_plain_close',
      'PVTI_self',
      'PVTI_422',
      'PVTI_500',
      'PVTI_403wf',
      'PVTI_merge500',
      'PVTI_conflict',
      'PVTI_merge405',
      'PVTI_merge405other',
      'PVTI_ci',
      'PVTI_gone',
      'PVTI_close',
      'PVTI_stale_merge',
      'PVTI_stale_ci',
      'PVTI_stale_conflict',
      'PVTI_conflict_preparation_skipped',
      'PVTI_match_merge',
      'PVTI_unloadable_merge',
      'PVTI_noproj_reviewclose',
      'PVTI_pin_close_issue',
      'PVTI_pin_close_pr',
      'PVTI_pin_unnecessary_issue',
      'PVTI_pin_unnecessary_pr',
      'PVTI_pin_approve_issue',
      'PVTI_pin_approve_pr',
      'PVTI_pin_request_issue',
      'PVTI_pin_request_pr',
    ];

    beforeEach(() => {
      issueRepository.getAllIssues.mockResolvedValue({
        issues: reviewProjectItemIds.map((itemId) => ({
          ...issue,
          itemId,
          isPr: ![
            'PVTI_c_totally_wrong',
            'PVTI_elapsed_totally_wrong',
            'PVTI_row5_review',
            'PVTI_review_already_target',
            'PVTI_unnecessary',
            'PVTI_elapsed_unnecessary',
            'PVTI_unnecessary_issue_comment',
            'PVTI_unnecessary_dup',
          ].includes(itemId),
          url:
            itemId === 'PVTI_c_totally_wrong' ||
            itemId === 'PVTI_elapsed_totally_wrong' ||
            itemId === 'PVTI_unnecessary' ||
            itemId === 'PVTI_elapsed_unnecessary'
              ? itemId === 'PVTI_elapsed_totally_wrong'
                ? 'https://github.com/HiromiShikata/r/issues/1'
                : itemId === 'PVTI_elapsed_unnecessary'
                  ? 'https://github.com/HiromiShikata/r/issues/7'
                  : 'https://github.com/o/r/issues/7'
              : itemId === 'PVTI_row5_review' ||
                  itemId === 'PVTI_review_already_target' ||
                  itemId === 'PVTI_unnecessary_issue_comment'
                ? 'https://github.com/o/r/issues/9'
                : itemId === 'PVTI_unnecessary_dup'
                  ? 'https://github.com/o/r/issues/8'
                  : itemId === 'PVTI_resolver'
                    ? 'https://github.com/acme-labs/acme-portal-mock/pull/178'
                    : 'https://github.com/o/r/pull/1',
        })),
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: 'https://github.com/o/r/pull/1',
          branchName: null,
          createdAt: new Date(0),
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
        },
        {
          url: 'https://github.com/HiromiShikata/r/pull/1',
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);
    });

    const expectNoReviewWrites = (): void => {
      expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(issueRepository.approvePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
      expect(
        issueRepository.requestChangesWithInlineComment,
      ).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    };

    const legitimateReviewCases: Array<{
      name: string;
      action: string;
      projectItemId: string;
      itemUrl: string;
      isPr: boolean;
      body: Record<string, unknown>;
    }> = [
      {
        name: 'close linked issue',
        action: 'close',
        projectItemId: 'PVTI_pin_close_issue',
        itemUrl: 'https://github.com/o/r/issues/1',
        isPr: false,
        body: { commentBody: 'closing' },
      },
      {
        name: 'close linked pull request',
        action: 'close',
        projectItemId: 'PVTI_pin_close_pr',
        itemUrl: 'https://github.com/o/r/pull/1',
        isPr: true,
        body: { commentBody: 'closing' },
      },
      {
        name: 'unnecessary linked issue',
        action: 'unnecessary',
        projectItemId: 'PVTI_pin_unnecessary_issue',
        itemUrl: 'https://github.com/o/r/issues/1',
        isPr: false,
        body: {
          issueUrl: 'https://github.com/o/r/issues/1',
          commentBody: 'unnecessary',
        },
      },
      {
        name: 'unnecessary linked pull request',
        action: 'unnecessary',
        projectItemId: 'PVTI_pin_unnecessary_pr',
        itemUrl: 'https://github.com/o/r/pull/1',
        isPr: true,
        body: {
          issueUrl: 'https://github.com/o/r/pull/1',
          commentBody: 'unnecessary',
        },
      },
      {
        name: 'approve and merge linked issue',
        action: 'approve_and_merge',
        projectItemId: 'PVTI_pin_approve_issue',
        itemUrl: 'https://github.com/o/r/issues/1',
        isPr: false,
        body: {},
      },
      {
        name: 'approve and merge linked pull request',
        action: 'approve_and_merge',
        projectItemId: 'PVTI_pin_approve_pr',
        itemUrl: 'https://github.com/o/r/pull/1',
        isPr: true,
        body: {},
      },
      {
        name: 'request changes on linked issue',
        action: 'request_changes',
        projectItemId: 'PVTI_pin_request_issue',
        itemUrl: 'https://github.com/o/r/issues/1',
        isPr: false,
        body: { commentBody: 'please fix', changedFilePath: 'src/a.ts' },
      },
      {
        name: 'request changes on linked pull request',
        action: 'request_changes',
        projectItemId: 'PVTI_pin_request_pr',
        itemUrl: 'https://github.com/o/r/pull/1',
        isPr: true,
        body: { commentBody: 'please fix', changedFilePath: 'src/a.ts' },
      },
    ];

    it.each(legitimateReviewCases)(
      'PIN $name succeeds for a pull request linked to the project item',
      async ({ action, projectItemId, itemUrl, isPr, body }) => {
        issueRepository.getAllIssues.mockResolvedValue({
          issues: [
            {
              ...issue,
              itemId: projectItemId,
              url: itemUrl,
              isPr,
            },
          ],
          project,
          cacheUsed: false,
        });
        if (!isPr || action === 'unnecessary') {
          issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
            {
              url: 'https://github.com/o/r/pull/1',
              branchName: null,
              createdAt: new Date(0),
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
            },
          ]);
        }
        if (action === 'unnecessary') {
          issueRepository.getIssueByUrl.mockResolvedValue({
            ...issue,
            url: 'https://github.com/o/r/issues/1',
            labels: [],
          });
          issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
            ...issue,
            url: 'https://github.com/o/r/issues/1',
            labels: [],
          });
        }
        const response = await handleReview(context, {
          pjcode: 'acme',
          action,
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId,
          ...body,
        });
        expect(response.statusCode).toBe(200);
        if (action === 'close' || action === 'unnecessary') {
          expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
            'https://github.com/o/r/pull/1',
          );
        }
        if (action === 'close' || action === 'unnecessary') {
          expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
            'https://github.com/o/r/pull/1',
            action === 'close' ? 'closing' : 'unnecessary',
          );
        }
        if (action === 'unnecessary') {
          expect(issueRepository.updateStatus).toHaveBeenCalled();
        }
        if (action === 'approve_and_merge') {
          expect(issueRepository.approvePullRequest).toHaveBeenCalledWith(
            'https://github.com/o/r/pull/1',
          );
          expect(issueRepository.mergePullRequest).toHaveBeenCalledWith(
            'https://github.com/o/r/pull/1',
          );
          expect(issueRepository.updateStatus).toHaveBeenCalled();
        }
        if (action === 'request_changes') {
          issueRepository.requestChangesWithInlineComment.mockResolvedValue(
            isPr
              ? [
                  { kind: 'reviewSummary', id: 1 },
                  { kind: 'review', id: 2 },
                ]
              : [{ kind: 'issue', id: 1 }],
          );
          expect(
            issueRepository.requestChangesWithInlineComment,
          ).toHaveBeenCalledWith(
            'https://github.com/o/r/pull/1',
            'src/a.ts',
            'please fix',
            null,
          );
          expect(issueRepository.updateStatus).toHaveBeenCalled();
        }
      },
    );

    const reviewBindingFailureCases: Array<{
      name: string;
      action: string;
      projectItemId: string;
      prUrl: string;
      relatedPrUrl: string;
      body: Record<string, unknown>;
    }> = [
      {
        name: 'unlinked pull request in the same repository',
        action: 'close',
        projectItemId: 'PVTI_red_same_repo',
        prUrl: 'https://github.com/o/r/pull/1',
        relatedPrUrl: 'https://github.com/o/r/pull/99',
        body: { commentBody: 'closing' },
      },
      {
        name: 'pull request in another repository',
        action: 'unnecessary',
        projectItemId: 'PVTI_red_other_repo',
        prUrl: 'https://github.com/other-org/other-repo/pull/9',
        relatedPrUrl: 'https://github.com/o/r/pull/99',
        body: {
          issueUrl: 'https://github.com/o/r/issues/1',
          commentBody: 'unnecessary',
        },
      },
      {
        name: 'project item absent from the project',
        action: 'approve_and_merge',
        projectItemId: 'PVTI_not_in_project',
        prUrl: 'https://github.com/o/r/pull/1',
        relatedPrUrl: 'https://github.com/o/r/pull/99',
        body: {},
      },
      {
        name: 'unlinked pull request for request changes',
        action: 'request_changes',
        projectItemId: 'PVTI_red_request_changes',
        prUrl: 'https://github.com/o/r/pull/1',
        relatedPrUrl: 'https://github.com/o/r/pull/99',
        body: { commentBody: 'please fix', changedFilePath: 'src/a.ts' },
      },
    ];

    it.each(reviewBindingFailureCases)(
      'RED rejects $name before any review write',
      async ({ name, action, projectItemId, prUrl, relatedPrUrl, body }) => {
        issueRepository.getAllIssues.mockResolvedValueOnce({
          issues:
            name === 'project item absent from the project'
              ? []
              : [
                  {
                    ...issue,
                    itemId: projectItemId,
                    url: 'https://github.com/o/r/issues/1',
                    isPr: false,
                  },
                ],
          project,
          cacheUsed: false,
        });
        issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
          {
            url: relatedPrUrl,
            branchName: null,
            createdAt: new Date(0),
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
          },
        ]);
        if (action === 'unnecessary') {
          issueRepository.getIssueByUrl.mockResolvedValue({
            ...issue,
            url: 'https://github.com/o/r/issues/1',
            labels: [],
          });
        }
        const response = await handleReview(context, {
          pjcode: 'acme',
          action,
          prUrl,
          projectItemId,
          ...body,
        });
        expect(response.statusCode).toBe(
          name === 'project item absent from the project' ? 400 : 403,
        );
        expect(hasErrorMessage(response.body)).toBe(true);
        expectNoReviewWrites();
      },
    );

    it('RED rejects a project item absent from the project for every review action', async () => {
      const cases = [
        {
          action: 'close',
          body: { commentBody: 'closing' },
        },
        {
          action: 'unnecessary',
          body: {
            issueUrl: 'https://github.com/o/r/issues/1',
            commentBody: 'unnecessary',
          },
        },
        { action: 'approve_and_merge', body: {} },
        {
          action: 'request_changes',
          body: { commentBody: 'please fix', changedFilePath: 'src/a.ts' },
        },
      ];
      for (const { action, body } of cases) {
        issueRepository.getAllIssues.mockResolvedValueOnce({
          issues: [],
          project,
          cacheUsed: false,
        });
        if (action === 'unnecessary') {
          issueRepository.getIssueByUrl.mockResolvedValue({
            ...issue,
            url: 'https://github.com/o/r/issues/1',
            labels: [],
          });
        }
        const response = await handleReview(context, {
          pjcode: 'acme',
          action,
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_red_absent',
          ...body,
        });
        expect(response.statusCode).toBe(400);
        expect(hasErrorMessage(response.body)).toBe(true);
        expectNoReviewWrites();
      }
    });

    it('RED rethrows getAllIssues failures before any review write', async () => {
      issueRepository.getAllIssues.mockRejectedValueOnce(
        new Error('github unavailable'),
      );
      await expect(
        handleReview(context, {
          pjcode: 'acme',
          action: 'close',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_red_get_all_error',
          commentBody: 'closing',
        }),
      ).rejects.toThrow('github unavailable');
      expectNoReviewWrites();
    });

    it('RED rethrows findRelatedOpenPRs failures before any review write', async () => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_red_related_error',
            url: 'https://github.com/o/r/issues/1',
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockRejectedValueOnce(
        new Error('github unavailable'),
      );
      await expect(
        handleReview(context, {
          pjcode: 'acme',
          action: 'close',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_red_related_error',
          commentBody: 'closing',
        }),
      ).rejects.toThrow('github unavailable');
      expectNoReviewWrites();
    });

    it('RED rejects close when project resolution returns null before writing', async () => {
      const contextWithoutProject: ConsoleOperationContext = {
        ...context,
        resolveProject: async () => null,
      };
      const response = await handleReview(contextWithoutProject, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_red_null_project',
        commentBody: 'closing',
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
    });

    it('RED rejects an item with no related open pull requests before writing', async () => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_red_empty_related',
            url: 'https://github.com/o/r/issues/1',
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([]);
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_red_empty_related',
        commentBody: 'closing',
      });
      expect(response.statusCode).toBe(403);
      expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
    });
    it('approves and merges, sets Awaiting workspace then records done', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_a',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.approvePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(issueRepository.mergePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({
          itemId: 'PVTI_a',
          url: 'https://github.com/o/r/pull/1',
        }),
        'status_aw',
      );
      expect(issueRepository.get).not.toHaveBeenCalled();
      expectRecordedOnlyIn('PVTI_a', CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES);
    });

    it('RED approves a pull request whose CI status is unavailable when the item links it', async () => {
      const linkedPullRequestWithUnavailableCi = {
        url: 'https://github.com/o/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE' as const,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        reviewDecision: null,
        ciStatusAvailability: 'UNAVAILABLE' as const,
      };
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_a',
            url: 'https://github.com/o/r/issues/1',
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockImplementation((_url, options) =>
        Promise.resolve(
          options?.includeCiStatusUnavailable === true
            ? [linkedPullRequestWithUnavailableCi]
            : [],
        ),
      );
      issueRepository.getOpenPullRequest.mockResolvedValue({
        url: 'https://github.com/o/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        ciStatusAvailability: 'AVAILABLE',
        reviewDecision: null,
      });
      issueRepository.getPullRequestDetail.mockResolvedValue({
        title: 'Test PR',
        state: 'open',
        merged: false,
        isDraft: false,
        additions: 0,
        deletions: 0,
        changedFiles: 0,
        headRefName: 'feature',
        baseRefName: 'main',
        author: 'other-user',
        files: [],
      });
      issueRepository.mergePullRequest.mockResolvedValue(undefined);

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_a',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.approvePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
    });

    it('RED looks up linked pull requests with the console detail option', async () => {
      const linkedPullRequestWithUnavailableCi = {
        url: 'https://github.com/o/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE' as const,
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        reviewDecision: null,
        ciStatusAvailability: 'UNAVAILABLE' as const,
      };
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_a',
            url: 'https://github.com/o/r/issues/1',
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockImplementation((_url, options) =>
        Promise.resolve(
          options?.includeCiStatusUnavailable === true
            ? [linkedPullRequestWithUnavailableCi]
            : [],
        ),
      );
      issueRepository.getOpenPullRequest.mockResolvedValue({
        url: 'https://github.com/o/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        ciStatusAvailability: 'AVAILABLE',
        reviewDecision: null,
      });
      issueRepository.getPullRequestDetail.mockResolvedValue({
        title: 'Test PR',
        state: 'open',
        merged: false,
        isDraft: false,
        additions: 0,
        deletions: 0,
        changedFiles: 0,
        headRefName: 'feature',
        baseRefName: 'main',
        author: 'other-user',
        files: [],
      });
      issueRepository.mergePullRequest.mockResolvedValue(undefined);

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_a',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.findRelatedOpenPRs).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        { includeCiStatusUnavailable: true },
      );
    });

    it('resolves the issue repository from the url of the operated pull request', async () => {
      const resolvedUrls: string[] = [];
      const contextRecordingResolvedUrls: ConsoleOperationContext = {
        ...context,
        resolveIssueRepository: (issueOrPullRequestUrl: string) => {
          resolvedUrls.push(issueOrPullRequestUrl);
          return issueRepository;
        },
      };

      await handleReview(contextRecordingResolvedUrls, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/acme-labs/acme-portal-mock/pull/178',
        projectItemId: 'PVTI_resolver',
      });

      expect(resolvedUrls).toContain(
        'https://github.com/acme-labs/acme-portal-mock/pull/178',
      );
    });

    it('requests changes with the inline comment anchored to a line and side', async () => {
      issueRepository.requestChangesWithInlineComment.mockResolvedValue([
        { kind: 'reviewSummary', id: 1 },
        { kind: 'review', id: 2 },
      ]);
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'request_changes',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_b',
        commentBody: 'please fix',
        changedFilePath: 'src/a.ts',
        line: 17,
        side: 'RIGHT',
      });
      expect(response.statusCode).toBe(200);
      expect(
        issueRepository.requestChangesWithInlineComment,
      ).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        'src/a.ts',
        'please fix',
        {
          line: 17,
          side: 'RIGHT',
        },
      );
      expectRecordedOnlyIn('PVTI_b', CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES);
    });

    it('requests changes without a line anchor when line and side are missing', async () => {
      issueRepository.requestChangesWithInlineComment.mockResolvedValue([
        { kind: 'reviewSummary', id: 1 },
        { kind: 'review', id: 2 },
      ]);
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'request_changes',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_b',
        commentBody: 'please fix',
        changedFilePath: 'src/a.ts',
      });
      expect(response.statusCode).toBe(200);
      expect(
        issueRepository.requestChangesWithInlineComment,
      ).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        'src/a.ts',
        'please fix',
        null,
      );
      expectRecordedOnlyIn('PVTI_b', CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES);
    });

    it('rejects request_changes without a comment body', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'request_changes',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_b',
      });
      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.requestChangesWithInlineComment,
      ).not.toHaveBeenCalled();
    });

    it('closes a pull request and posts a comment', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_c',
        commentBody: 'closing',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        'closing',
      );
      expectRecordedAcrossTabs('PVTI_c');
    });

    it('appends elapsed time to the totally wrong review comment', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/HiromiShikata/r/pull/1',
        issueUrl: 'https://github.com/HiromiShikata/r/issues/1',
        projectItemId: 'PVTI_elapsed_totally_wrong',
        commentBody: 'totally wrong',
        openedToActionMs: 192_000,
        elapsedAction: 'totally_wrong',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/HiromiShikata/r/pull/1',
        `totally wrong\n\n${formatConsoleElapsedTimeLine({ openedToActionMs: 192_000, action: 'totally_wrong' })}`,
      );
    });

    it('closes a pull request and moves linked issue to Awaiting workspace when issueUrl is provided', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/o/r/pull/1',
        issueUrl: 'https://github.com/o/r/issues/7',
        projectItemId: 'PVTI_c_totally_wrong',
        commentBody: 'totally wrong',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        'totally wrong',
      );
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({
          itemId: 'PVTI_c_totally_wrong',
          url: 'https://github.com/o/r/issues/7',
        }),
        'status_aw',
      );
      expectRecordedAcrossTabs('PVTI_c_totally_wrong');
    });

    it('updateStatusByName overwrites a review-triggered Status when the live Status moved away from expectedStatusName and is not Preparation', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/9',
        itemId: 'PVTI_row5_review',
        status: 'Done',
      });
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/9',
        itemId: 'PVTI_row5_review',
        status: 'Done',
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/o/r/pull/1',
        issueUrl: 'https://github.com/o/r/issues/9',
        projectItemId: 'PVTI_row5_review',
        expectedStatusName: 'Awaiting Quality Check',
      });
      expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
      expect(response.statusCode).toBe(200);
    });

    it('updateStatusByName treats a review close with a linked issue as success without writing the Status when the live Status already equals Awaiting workspace, and still closes the pull request, comments and records done', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/9',
        itemId: 'PVTI_review_already_target',
        status: 'Awaiting workspace',
      });
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/9',
        itemId: 'PVTI_review_already_target',
        status: 'Awaiting workspace',
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/o/r/pull/1',
        issueUrl: 'https://github.com/o/r/issues/9',
        projectItemId: 'PVTI_review_already_target',
        commentBody: 'closing',
        expectedStatusName: 'Awaiting Owner',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        'closing',
      );
      expectRecordedAcrossTabs('PVTI_review_already_target');
    });

    it('marks a pull request unnecessary by closing it, labelling the item chore and moving it to Awaiting workspace', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/7',
        org: 'o',
        repo: 'r',
        number: 7,
        labels: ['bug'],
      });
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/7',
        org: 'o',
        repo: 'r',
        number: 7,
        labels: ['bug'],
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'unnecessary',
        prUrl: 'https://github.com/o/r/pull/1',
        issueUrl: 'https://github.com/o/r/issues/7',
        projectItemId: 'PVTI_unnecessary',
        commentBody: 'This pull request is unnecessary.',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        'This pull request is unnecessary.',
      );
      expect(issueRepository.updateLabels).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'https://github.com/o/r/issues/7' }),
        ['bug', 'chore'],
      );
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({ itemId: 'PVTI_unnecessary' }),
        'status_aw',
      );
      expectRecordedAcrossTabs('PVTI_unnecessary');
    });

    it('keeps the unnecessary action ownership guard active when elapsed timing is present', async () => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_unnecessary',
            url: 'https://github.com/o/r/issues/1',
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'unnecessary',
        prUrl: 'https://github.com/o/r/pull/1',
        issueUrl: 'https://github.com/o/r/issues/99',
        projectItemId: 'PVTI_unnecessary',
        commentBody: 'unnecessary',
        openedToActionMs: 192_000,
        elapsedAction: 'unnecessary',
      });
      expect(response.statusCode).toBe(403);
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('appends elapsed time to the unnecessary review comment', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/HiromiShikata/r/issues/7',
        org: 'HiromiShikata',
        repo: 'r',
        number: 7,
        labels: [],
      });
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
        ...issue,
        url: 'https://github.com/HiromiShikata/r/issues/7',
        org: 'HiromiShikata',
        repo: 'r',
        number: 7,
        labels: [],
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'unnecessary',
        prUrl: 'https://github.com/HiromiShikata/r/pull/1',
        issueUrl: 'https://github.com/HiromiShikata/r/issues/7',
        projectItemId: 'PVTI_elapsed_unnecessary',
        commentBody: 'This pull request is unnecessary.',
        openedToActionMs: 192_000,
        elapsedAction: 'unnecessary',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/HiromiShikata/r/pull/1',
        `This pull request is unnecessary.\n\n${formatConsoleElapsedTimeLine({ openedToActionMs: 192_000, action: 'unnecessary' })}`,
      );
      const elapsedMarker = formatConsoleElapsedTimeLine({
        openedToActionMs: 192_000,
        action: 'unnecessary',
      });
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(
        issueRepository.createCommentByUrl.mock.calls.filter(([, body]) =>
          body.includes(elapsedMarker),
        ),
      ).toHaveLength(1);
    });

    it('tells the linked issue that the unnecessary pull request must not be created again', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/9',
        org: 'o',
        repo: 'r',
        number: 9,
        labels: ['bug'],
      });
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/9',
        org: 'o',
        repo: 'r',
        number: 9,
        labels: ['bug'],
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
        {
          url: 'https://github.com/o/r/pull/3',
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);
      const issueCommentBody =
        'The pull request for this issue was unnecessary and has been closed: https://github.com/o/r/pull/3\n\nDo not create it again.';
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'unnecessary',
        prUrl: 'https://github.com/o/r/pull/3',
        issueUrl: 'https://github.com/o/r/issues/9',
        projectItemId: 'PVTI_unnecessary_issue_comment',
        commentBody: 'This pull request is unnecessary.',
        issueCommentBody,
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/9',
        issueCommentBody,
      );
    });

    it('keeps the chore label once when the unnecessary item already carries it', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/8',
        org: 'o',
        repo: 'r',
        number: 8,
        labels: ['chore'],
      });
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/8',
        org: 'o',
        repo: 'r',
        number: 8,
        labels: ['chore'],
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
        {
          url: 'https://github.com/o/r/pull/2',
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'unnecessary',
        prUrl: 'https://github.com/o/r/pull/2',
        issueUrl: 'https://github.com/o/r/issues/8',
        projectItemId: 'PVTI_unnecessary_dup',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateLabels).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({ itemId: 'PVTI_unnecessary_dup' }),
        'status_aw',
      );
    });

    it('rejects an unnecessary action without an issueUrl', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'unnecessary',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_unnecessary_missing',
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
    });

    it('leaves labels and status untouched for the plain close action', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_plain_close',
        commentBody: 'closing',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateLabels).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('rejects an unknown review action', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'frobnicate',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_c',
      });
      expect(response.statusCode).toBe(400);
    });

    it('rejects a missing prUrl', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        projectItemId: 'PVTI_c',
      });
      expect(response.statusCode).toBe(400);
    });

    it('rejects a missing action', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_c',
      });
      expect(response.statusCode).toBe(400);
    });

    it('rejects a missing projectItemId', async () => {
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
      });
      expect(response.statusCode).toBe(400);
    });

    it('merges without approving using the request project item id without a GraphQL item fetch', async () => {
      issueRepository.get.mockResolvedValue(null);
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_c',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.get).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({ itemId: 'PVTI_c' }),
        'status_aw',
      );
    });

    it('returns 400 when the Awaiting workspace status is absent', async () => {
      const contextWithoutStatus = contextForProject({
        ...project,
        status: { name: 'Status', fieldId: 'f', statuses: [] },
      });
      const response = await handleReview(contextWithoutStatus, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_c',
      });
      expect(response.statusCode).toBe(400);
    });

    it('skips approval and merges directly when the pull request author matches the authenticated account', async () => {
      issueRepository.getPullRequestDetail.mockResolvedValue({
        title: 'Self PR',
        state: 'open',
        merged: false,
        isDraft: false,
        additions: 0,
        deletions: 0,
        changedFiles: 0,
        headRefName: 'feature',
        baseRefName: 'main',
        author: 'authenticated-user',
        files: [],
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_self',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.approvePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.mergePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
    });

    it('merges the pull request when approvePullRequest returns HTTP 422', async () => {
      issueRepository.getPullRequestDetail.mockResolvedValue(null);
      issueRepository.approvePullRequest.mockRejectedValue(
        new Error(
          'Failed to approve PR https://github.com/o/r/pull/1: HTTP 422 Review Can not approve your own pull request',
        ),
      );
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_422',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.mergePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(issueRepository.updateStatus).toHaveBeenCalled();
    });

    it('uses the pull request head SHA supplied by the console request over the click-time head', async () => {
      issueRepository.getPullRequestDetail.mockResolvedValue({
        title: 'Test PR',
        state: 'open',
        merged: false,
        isDraft: false,
        additions: 0,
        deletions: 0,
        changedFiles: 0,
        headRefName: 'feature',
        baseRefName: 'main',
        headSha: 'click-time-head',
        author: 'other-user',
        files: [],
      });

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_a',
        headSha: 'owner-seen-head',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.approvePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        'owner-seen-head',
      );
      expect(issueRepository.mergePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        'owner-seen-head',
      );
    });

    it('re-throws errors other than HTTP 422 from approvePullRequest', async () => {
      issueRepository.getPullRequestDetail.mockResolvedValue(null);
      issueRepository.approvePullRequest.mockRejectedValue(
        new Error(
          'Failed to approve PR https://github.com/o/r/pull/1: HTTP 500 Internal Server Error',
        ),
      );
      await expect(
        handleReview(context, {
          pjcode: 'acme',
          action: 'approve_and_merge',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_500',
        }),
      ).rejects.toThrow('HTTP 500');
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
    });

    it('returns 400 when mergePullRequest fails with a 403 workflow scope error', async () => {
      issueRepository.mergePullRequest.mockRejectedValue(
        new Error(
          'Failed to merge PR https://github.com/o/r/pull/1: HTTP 403 permission denied, the token cannot perform this operation refusing to allow an OAuth App to create or update workflow `.github/workflows/test.yml` without `workflow` scope',
        ),
      );
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_403wf',
      });
      expect(response.statusCode).toBe(400);
      expect(response.body).toMatchObject({
        error: `Cannot merge: this pull request modifies workflow files and the configured token lacks 'workflow' scope. Please merge this pull request manually.`,
      });
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('re-throws merge errors that are neither the 403 workflow scope error nor a merge conflict', async () => {
      issueRepository.mergePullRequest.mockRejectedValue(
        new Error(
          'Failed to merge PR https://github.com/o/r/pull/1: HTTP 500 Internal Server Error',
        ),
      );
      await expect(
        handleReview(context, {
          pjcode: 'acme',
          action: 'approve_and_merge',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_merge500',
        }),
      ).rejects.toThrow('HTTP 500');
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('adds exactly one elapsed comment on the HiromiShikata conflict route', async () => {
      issueRepository.getOpenPullRequest.mockResolvedValue({
        url: 'https://github.com/HiromiShikata/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: true,
        mergeable: 'CONFLICTING',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        reviewDecision: null,
        ciStatusAvailability: 'AVAILABLE',
      });
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_conflict',
            url: 'https://github.com/HiromiShikata/r/issues/1',
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
        {
          url: 'https://github.com/HiromiShikata/r/pull/1',
          branchName: null,
          createdAt: new Date(0),
          isDraft: false,
          isConflicted: true,
          mergeable: 'CONFLICTING',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
          reviewDecision: null,
          ciStatusAvailability: 'AVAILABLE',
        },
      ]);
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/HiromiShikata/r/pull/1',
        projectItemId: 'PVTI_conflict',
        openedToActionMs: 192_000,
        elapsedAction: 'approve_and_merge',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/HiromiShikata/r/pull/1',
        `${AUTO_STATUS_CHECK_CONFLICT_MESSAGE}\n\n${formatConsoleElapsedTimeLine({ openedToActionMs: 192_000, action: 'approve_and_merge' })}`,
      );
    });

    it('posts a conflict comment, moves to Awaiting workspace, and returns 200 when the pull request has a merge conflict', async () => {
      issueRepository.getOpenPullRequest.mockResolvedValue({
        url: 'https://github.com/o/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: true,
        mergeable: 'CONFLICTING',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        ciStatusAvailability: 'AVAILABLE',
        reviewDecision: null,
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_conflict',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        AUTO_STATUS_CHECK_CONFLICT_MESSAGE,
      );
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({
          itemId: 'PVTI_conflict',
          url: 'https://github.com/o/r/pull/1',
        }),
        'status_aw',
      );
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
      expectRecordedOnlyIn(
        'PVTI_conflict',
        CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES,
      );
    });

    it('posts a conflict comment, moves to Awaiting workspace, and returns 200 when GitHub rejects the merge with a merge conflict after the pre-check passed', async () => {
      issueRepository.getOpenPullRequest.mockResolvedValue({
        url: 'https://github.com/o/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        ciStatusAvailability: 'AVAILABLE',
        reviewDecision: null,
      });
      issueRepository.mergePullRequest.mockRejectedValue(
        new Error(
          'Failed to merge PR https://github.com/o/r/pull/1: HTTP 405 Pull Request has merge conflicts',
        ),
      );
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_merge405',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.mergePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        AUTO_STATUS_CHECK_CONFLICT_MESSAGE,
      );
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({
          itemId: 'PVTI_merge405',
          url: 'https://github.com/o/r/pull/1',
        }),
        'status_aw',
      );
      expectRecordedOnlyIn(
        'PVTI_merge405',
        CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES,
      );
    });

    it('re-throws an HTTP 405 merge error that does not report merge conflicts', async () => {
      issueRepository.mergePullRequest.mockRejectedValue(
        new Error(
          'Failed to merge PR https://github.com/o/r/pull/1: HTTP 405 Required status check is expected',
        ),
      );
      await expect(
        handleReview(context, {
          pjcode: 'acme',
          action: 'approve_and_merge',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_merge405other',
        }),
      ).rejects.toThrow('HTTP 405 Required status check is expected');
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('returns 400 without a conflict comment or Status update when the pull request head changed during merge', async () => {
      issueRepository.mergePullRequest.mockRejectedValue(
        new Error(
          'Failed to merge PR https://github.com/o/r/pull/1: HTTP 409 Head branch was modified. Review and try the merge again.',
        ),
      );
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_merge405',
        headSha: 'seen-head-sha',
      });
      expect(response).toEqual({
        statusCode: 400,
        body: {
          error:
            'Cannot merge: the pull request head changed after it was displayed. Reload the pull request and review the new commits before merging.',
        },
      });
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('returns 400 with check names when required checks are not green', async () => {
      issueRepository.getOpenPullRequest.mockResolvedValue({
        url: 'https://github.com/o/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: false,
        isCiStateSuccess: false,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: ['test', 'lint'],
        ciStatusAvailability: 'AVAILABLE',
        reviewDecision: null,
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_ci',
      });
      expect(response.statusCode).toBe(400);
      expect(response.body).toMatchObject({
        error: 'Cannot merge: required checks are not green: test, lint',
      });
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
    });

    it('returns 400 when the pull request is not found or already closed', async () => {
      issueRepository.getOpenPullRequest.mockResolvedValue(null);
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_gone',
      });
      expect(response.statusCode).toBe(400);
      expect(response.body).toMatchObject({
        error: 'Cannot merge: pull request not found or already closed',
      });
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
    });

    it('records a close event when approve_and_merge succeeds', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-10T12:00:00Z'));
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_close',
      });
      expect(response.statusCode).toBe(200);
      expect(countCloseEvents(baseDir, 'acme', Date.now())).toEqual({
        h1: 1,
        h3: 0,
        h5: 0,
      });
      jest.useRealTimers();
    });

    it('approve_and_merge rejects with the Status-changed 400 before any pull request write when the live Status differs from expectedStatusName', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/pull/1',
        itemId: 'PVTI_stale_merge',
        status: 'Todo',
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_stale_merge',
        expectedStatusName: 'Preparation',
      });
      expect(response.statusCode).toBe(400);
      expect(errorMessageOf(response.body)).toContain(
        'Status changed since this action was queued',
      );
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.approvePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('approve_and_merge checks the pressed task item Status, not the pull request Status, and merges when the task is still Awaiting Owner', async () => {
      const taskUrl = 'https://github.com/o/r/issues/7';
      const prUrl = 'https://github.com/o/r/pull/1';
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_task_merge',
            url: taskUrl,
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: prUrl,
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);
      issueRepository.getIssueByUrl.mockImplementation((url: string) =>
        Promise.resolve(
          url === taskUrl
            ? { ...issue, url: taskUrl, status: 'Awaiting Owner' }
            : { ...issue, url: prUrl, status: null },
        ),
      );
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl,
        projectItemId: 'PVTI_task_merge',
        expectedStatusName: 'Awaiting Owner',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.mergePullRequest).toHaveBeenCalled();
    });

    it('approve_and_merge rejects with the Status-changed 400 when the pressed task item Status differs, even though the pull request has no Status', async () => {
      const taskUrl = 'https://github.com/o/r/issues/7';
      const prUrl = 'https://github.com/o/r/pull/1';
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_task_moved',
            url: taskUrl,
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: prUrl,
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);
      issueRepository.getIssueByUrl.mockImplementation((url: string) =>
        Promise.resolve(
          url === taskUrl
            ? { ...issue, url: taskUrl, status: 'Todo' }
            : { ...issue, url: prUrl, status: null },
        ),
      );
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl,
        projectItemId: 'PVTI_task_moved',
        expectedStatusName: 'Awaiting Owner',
      });
      expect(response.statusCode).toBe(400);
      expect(errorMessageOf(response.body)).toContain(
        'Status changed since this action was queued',
      );
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
    });

    it('approve_and_merge on a conflicted pull request does not overwrite a task item whose live Status is Preparation', async () => {
      const taskUrl = 'https://github.com/o/r/issues/7';
      const prUrl = 'https://github.com/o/r/pull/1';
      issueRepository.getOpenPullRequest.mockResolvedValue({
        url: prUrl,
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: true,
        mergeable: 'CONFLICTING',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        reviewDecision: null,
        ciStatusAvailability: 'AVAILABLE',
      });
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_task_conflict_prep',
            url: taskUrl,
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: prUrl,
          branchName: null,
          createdAt: new Date(0),
          isDraft: false,
          isConflicted: true,
          mergeable: 'CONFLICTING',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isResolvedAllReviewComments: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
          reviewDecision: null,
          ciStatusAvailability: 'AVAILABLE',
        },
      ]);
      issueRepository.getIssueByUrl.mockImplementation((url: string) =>
        Promise.resolve(
          url === taskUrl
            ? { ...issue, url: taskUrl, status: 'Preparation' }
            : { ...issue, url: prUrl, status: null },
        ),
      );
      await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl,
        projectItemId: 'PVTI_task_conflict_prep',
        expectedStatusName: 'Awaiting Owner',
      });
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('approve_and_merge returns the required-checks 400 before the stale-Status rejection when the live Status differs and a required check is not green', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/pull/1',
        itemId: 'PVTI_stale_ci',
        status: 'Todo',
      });
      issueRepository.getOpenPullRequest.mockResolvedValue({
        url: 'https://github.com/o/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: false,
        isCiStateSuccess: false,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: ['test'],
        ciStatusAvailability: 'AVAILABLE',
        reviewDecision: null,
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_stale_ci',
        expectedStatusName: 'Preparation',
      });
      expect(response.statusCode).toBe(400);
      expect(response.body).toMatchObject({
        error: 'Cannot merge: required checks are not green: test',
      });
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.approvePullRequest).not.toHaveBeenCalled();
    });

    it('approve_and_merge posts the conflict comment and overwrites the Status to Awaiting workspace when the live Status differs and the pull request is conflicted', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/pull/1',
        itemId: 'PVTI_stale_conflict',
        status: 'Todo',
      });
      issueRepository.getOpenPullRequest.mockResolvedValue({
        url: 'https://github.com/o/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: true,
        mergeable: 'CONFLICTING',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        ciStatusAvailability: 'AVAILABLE',
        reviewDecision: null,
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_stale_conflict',
        expectedStatusName: 'Preparation',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        AUTO_STATUS_CHECK_CONFLICT_MESSAGE,
      );
      expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
    });

    it('approve_and_merge in the conflicted route skips the Status write without a done record when the live Status moved to Preparation', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/pull/1',
        itemId: 'PVTI_conflict_preparation_skipped',
        status: 'Preparation',
      });
      issueRepository.getOpenPullRequest.mockResolvedValue({
        url: 'https://github.com/o/r/pull/1',
        branchName: null,
        createdAt: new Date(0),
        isDraft: false,
        isConflicted: true,
        mergeable: 'CONFLICTING',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isResolvedAllReviewComments: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
        ciStatusAvailability: 'AVAILABLE',
        reviewDecision: null,
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_conflict_preparation_skipped',
        expectedStatusName: 'Awaiting Owner',
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ ok: true, statusSet: false });
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
    });

    it('set_status with commentBody writes nothing and reports the comment as posted when the Status moved to Preparation during the comment post', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      try {
        issueRepository.getIssueByUrl
          .mockResolvedValueOnce({
            ...issue,
            url: 'https://github.com/o/r/issues/1',
            itemId: 'PVTI_race',
            status: 'Awaiting Owner',
          })
          .mockResolvedValueOnce({
            ...issue,
            url: 'https://github.com/o/r/issues/1',
            itemId: 'PVTI_race',
            status: 'Preparation',
          });
        issueRepository.getAllIssues.mockResolvedValueOnce({
          issues: [
            projectItemFor('PVTI_race', 'https://github.com/o/r/issues/1'),
          ],
          project,
          cacheUsed: false,
        });
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action: 'set_status',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_race',
          statusName: 'Awaiting workspace',
          commentBody: 'a comment',
          expectedStatusName: 'Awaiting Owner',
        });
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateStatus).not.toHaveBeenCalled();
        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual({
          ok: true,
          commentPosted: true,
          statusSet: false,
        });
        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(logSpy).toHaveBeenCalledWith(
          `[console-operation] stale status operation skipped: issue=https://github.com/o/r/issues/1 statusAtTap="Awaiting Owner" current="Preparation" target="Awaiting workspace"`,
        );
      } finally {
        logSpy.mockRestore();
      }
    });

    it('approve_and_merge merges and then moves the item to Awaiting workspace when the live Status equals expectedStatusName', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/pull/1',
        itemId: 'PVTI_match_merge',
        status: 'Preparation',
      });
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_match_merge',
        expectedStatusName: 'Preparation',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.mergePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({ itemId: 'PVTI_match_merge' }),
        'status_aw',
      );
    });

    it('approve_and_merge returns the bad-gateway response without approving or merging when the live issue cannot be loaded for the Status check', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue(null);
      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_unloadable_merge',
        expectedStatusName: 'Preparation',
      });
      expect(issueRepository.getIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        { bypassCache: true },
      );
      expect(response).toEqual({
        statusCode: 502,
        body: {
          error: 'issue "https://github.com/o/r/pull/1" could not be loaded',
        },
      });
      expect(issueRepository.approvePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
    });
  });

  describe('handleTriage binding', () => {
    const linkedIssueUrl = 'https://github.com/o/r/issues/1';
    const unlinkedIssueUrl = 'https://github.com/o/r/issues/99';
    const linkedProjectItemId = 'PVTI_triage_binding_linked';
    const nextActionHourProject = {
      ...project,
      nextActionHour: {
        name: 'Next action hour',
        fieldId: 'nextActionHour',
        options: [],
      },
    };

    const bindingFailureCases = [
      {
        name: 'close rejects an issue URL that is not the project item URL',
        action: 'close',
        issueUrl: unlinkedIssueUrl,
        projectItemId: 'PVTI_triage_close_unlinked',
        expectedStatusCode: 403,
        body: {},
      },
      {
        name: 'set_next_action_hour rejects an issue URL that is not the project item URL',
        action: 'set_next_action_hour',
        issueUrl: unlinkedIssueUrl,
        projectItemId: 'PVTI_triage_hour_unlinked',
        expectedStatusCode: 403,
        body: { nextActionHour: 9 },
      },
      {
        name: 'close rejects a project item absent from the project',
        action: 'close',
        issueUrl: linkedIssueUrl,
        projectItemId: 'PVTI_absent_from_project',
        expectedStatusCode: 400,
        body: {},
      },
      {
        name: 'set_next_action_hour rejects a project item absent from the project',
        action: 'set_next_action_hour',
        issueUrl: linkedIssueUrl,
        projectItemId: 'PVTI_absent_from_project',
        expectedStatusCode: 400,
        body: { nextActionHour: 9 },
      },
    ];

    it('keeps the triage ownership guard active when elapsed timing is present', async () => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_triage_close_unlinked',
            url: linkedIssueUrl,
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'close',
        issueUrl: unlinkedIssueUrl,
        projectItemId: 'PVTI_triage_close_unlinked',
        openedToActionMs: 192_000,
        elapsedAction: 'close',
      });
      expect(response.statusCode).toBe(403);
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it.each([
      ['snooze_1hour', { nextActionHour: 9 }],
      ['snooze_3hours', { nextActionHour: 9 }],
      ['snooze_6hours', { nextActionHour: 9 }],
      ['snooze_1day', {}],
      ['snooze_2days', {}],
      ['snooze_3days', {}],
      ['snooze_5days', {}],
      ['snooze_1week', {}],
      ['snooze_1month', {}],
    ] as const)(
      'rejects %s ownership mismatch with and without elapsed timing',
      async (action, body) => {
        for (const timing of [false, true]) {
          jest.clearAllMocks();
          const projectItemId = `PVTI_${action}_${timing ? 'timed' : 'plain'}`;
          issueRepository.getAllIssues.mockResolvedValueOnce({
            issues: [
              {
                ...issue,
                itemId: projectItemId,
                url: linkedIssueUrl,
                isPr: false,
              },
            ],
            project:
              action.startsWith('snooze_') && 'nextActionHour' in body
                ? nextActionHourProject
                : project,
            cacheUsed: false,
          });
          const response = await handleTriage(
            contextForProject(
              action.startsWith('snooze_') && 'nextActionHour' in body
                ? nextActionHourProject
                : project,
            ),
            {
              pjcode: 'acme',
              action,
              issueUrl: unlinkedIssueUrl,
              projectItemId,
              ...body,
              ...(timing
                ? {
                    openedToActionMs: 192_000,
                    elapsedAction: 'snooze_1day',
                  }
                : {}),
            },
          );
          expect(response.statusCode).toBe(403);
          expect(issueRepository.updateNextActionDate).not.toHaveBeenCalled();
          expect(issueRepository.updateNextActionHour).not.toHaveBeenCalled();
          expect(issueRepository.updateStatus).not.toHaveBeenCalled();
          expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
        }
      },
    );

    it.each(bindingFailureCases)(
      'RED $name before any triage write',
      async ({ action, issueUrl, projectItemId, expectedStatusCode, body }) => {
        issueRepository.getAllIssues.mockResolvedValueOnce({
          issues:
            expectedStatusCode === 400
              ? []
              : [
                  {
                    ...issue,
                    itemId: projectItemId,
                    url: linkedIssueUrl,
                    isPr: false,
                  },
                ],
          project,
          cacheUsed: false,
        });
        const response = await handleTriage(
          contextForProject(
            action === 'set_next_action_hour' ? nextActionHourProject : project,
          ),
          {
            pjcode: 'acme',
            action,
            issueUrl,
            projectItemId,
            ...body,
          },
        );
        expect(response.statusCode).toBe(expectedStatusCode);
        expect(hasErrorMessage(response.body)).toBe(true);
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
        expect(issueRepository.updateNextActionHour).not.toHaveBeenCalled();
      },
    );

    it.each([
      {
        name: 'close',
        action: 'close',
        body: {},
      },
      {
        name: 'set_next_action_hour',
        action: 'set_next_action_hour',
        body: { nextActionHour: 9 },
      },
    ])(
      'PIN $name succeeds when the issue URL matches the linked project item',
      async ({ action, body }) => {
        issueRepository.getAllIssues.mockResolvedValueOnce({
          issues: [
            {
              ...issue,
              itemId: linkedProjectItemId,
              url: linkedIssueUrl,
              isPr: false,
            },
          ],
          project: nextActionHourProject,
          cacheUsed: false,
        });
        const response = await handleTriage(
          contextForProject(
            action === 'set_next_action_hour' ? nextActionHourProject : project,
          ),
          {
            pjcode: 'acme',
            action,
            issueUrl: linkedIssueUrl,
            projectItemId: linkedProjectItemId,
            ...body,
          },
        );
        expect(response.statusCode).toBe(200);
      },
    );
  });

  describe('workflow-repository request binds the close gate to the workflow-owning project', () => {
    const workflowRepositoryNameWithOwner = 'fleet-org/fleet-repo';
    const workflowPrUrl = 'https://github.com/fleet-org/fleet-repo/pull/9';
    const workflowItemId = 'PVTI_workflow_review_close';
    let workflowOwningProject: Project;
    beforeEach(() => {
      workflowOwningProject = {
        ...project,
        id: 'PVT_workflow_owner_review_close',
        url: 'https://github.com/orgs/fleet-org/projects/7',
      };
    });
    const workflowContext = (): ConsoleOperationContext => ({
      ...contextForProject(project),
      workflowRepositoryNameWithOwner,
      resolveWorkflowProjectBinding: async () => ({
        pjcode: 'fleet-pjcode',
        project: workflowOwningProject,
      }),
    });

    it('checks the item in the workflow-owning project and closes the pull request', async () => {
      issueRepository.getAllIssues.mockImplementation(async (projectId) =>
        projectId === workflowOwningProject.id
          ? {
              issues: [
                {
                  ...issue,
                  itemId: workflowItemId,
                  url: workflowPrUrl,
                  isPr: true,
                },
              ],
              project: workflowOwningProject,
              cacheUsed: false,
            }
          : { issues: [], project, cacheUsed: false },
      );

      const response = await handleReview(workflowContext(), {
        pjcode: 'acme',
        nameWithOwner: workflowRepositoryNameWithOwner,
        action: 'close',
        prUrl: workflowPrUrl,
        projectItemId: workflowItemId,
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
        workflowPrUrl,
      );
    });
  });

  describe('review close retry after a failed status write', () => {
    const issueUrl = 'https://github.com/o/r/issues/1';
    const prUrl = 'https://github.com/o/r/pull/1';
    const itemId = 'PVTI_review_close_retry';
    const request = {
      pjcode: 'acme',
      action: 'close',
      prUrl,
      projectItemId: itemId,
      issueUrl,
    };

    beforeEach(() => {
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [{ ...issue, itemId, url: issueUrl, isPr: false }],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url: prUrl,
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);
    });

    it('keeps the pull request open when the status write fails, so the retry still finds it linked and closes it', async () => {
      issueRepository.updateStatus.mockRejectedValueOnce(
        new Error('transient status write failure'),
      );

      await expect(
        handleReview(contextForProject(project), request),
      ).rejects.toThrow('transient status write failure');
      expect(issueRepository.closePullRequest).not.toHaveBeenCalled();

      const retry = await handleReview(contextForProject(project), request);

      expect(retry.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(prUrl);
    });

    it('retries a close whose response was lost after GitHub closed the pull request, asking the gate for closed linked pull requests', async () => {
      issueRepository.closePullRequest.mockRejectedValueOnce(
        new Error('connection reset after the close was applied'),
      );

      await expect(
        handleReview(contextForProject(project), request),
      ).rejects.toThrow('connection reset after the close was applied');

      const retry = await handleReview(contextForProject(project), request);

      expect(retry.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledTimes(2);
      expect(issueRepository.findRelatedOpenPRs).toHaveBeenCalledWith(
        issueUrl,
        expect.objectContaining({ includeClosedPullRequests: true }),
      );
    });
  });

  describe('triage close resolves its project before any write', () => {
    const issueUrl = 'https://github.com/o/r/issues/1';

    it.each(['close', 'close_not_planned'])(
      '%s rejects an unconfigured pjcode before any write',
      async (action) => {
        const response = await handleTriage(contextForProject(project), {
          pjcode: 'unconfigured',
          action,
          issueUrl,
          projectItemId: 'PVTI_triage_close_unconfigured',
        });

        expect(response.statusCode).toBe(400);
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      },
    );

    it.each(['close', 'close_not_planned'])(
      '%s rejects a configured pjcode whose project resolves to null before any write',
      async (action) => {
        const context: ConsoleOperationContext = {
          ...contextForProject(project),
          resolveProject: async () => null,
        };

        const response = await handleTriage(context, {
          pjcode: 'acme',
          action,
          issueUrl,
          projectItemId: 'PVTI_triage_close_null_project',
        });

        expect(response.statusCode).toBe(400);
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      },
    );
  });

  describe('workflow-repository request binds intmux writes to the workflow-owning project', () => {
    const workflowRepositoryNameWithOwner = 'fleet-org/fleet-repo';
    const workflowIssueUrl =
      'https://github.com/fleet-org/fleet-repo/issues/42';
    const workflowItemId = 'PVTI_workflow_intmux';
    let workflowOwningProject: Project;
    beforeEach(() => {
      workflowOwningProject = {
        ...project,
        id: 'PVT_workflow_owner_intmux',
        url: 'https://github.com/orgs/fleet-org/projects/8',
      };
    });

    it('checks the item and writes the In Tmux status in the workflow-owning project', async () => {
      issueRepository.getAllIssues.mockImplementation(async (projectId) =>
        projectId === workflowOwningProject.id
          ? {
              issues: [
                {
                  ...issue,
                  itemId: workflowItemId,
                  url: workflowIssueUrl,
                  isPr: false,
                },
              ],
              project: workflowOwningProject,
              cacheUsed: false,
            }
          : { issues: [], project, cacheUsed: false },
      );
      const context: ConsoleOperationContext = {
        ...contextForProject(project),
        workflowRepositoryNameWithOwner,
        resolveWorkflowProjectBinding: async () => ({
          pjcode: 'fleet-pjcode',
          project: workflowOwningProject,
        }),
      };

      const response = await handleIntmux(context, {
        pjcode: 'acme',
        nameWithOwner: workflowRepositoryNameWithOwner,
        action: 'set_intmux',
        issueUrl: workflowIssueUrl,
        projectItemId: workflowItemId,
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        workflowOwningProject,
        expect.objectContaining({ itemId: workflowItemId }),
        expect.anything(),
      );
    });
  });

  describe('handleIntmux binding', () => {
    const linkedIssueUrl = 'https://github.com/o/r/issues/1';
    const unlinkedIssueUrl = 'https://github.com/o/r/issues/99';
    const linkedProjectItemId = 'PVTI_intmux_binding_linked';

    const bindingCases = [
      {
        name: 'rejects an issue URL that is not the project item URL',
        issueUrl: unlinkedIssueUrl,
        projectItemId: 'PVTI_intmux_unlinked',
        expectedStatusCode: 403,
        items: [
          {
            ...issue,
            itemId: 'PVTI_intmux_unlinked',
            url: linkedIssueUrl,
            isPr: false,
          },
        ],
      },
      {
        name: 'rejects a project item absent from the project',
        issueUrl: linkedIssueUrl,
        projectItemId: 'PVTI_absent_from_project',
        expectedStatusCode: 400,
        items: [],
      },
    ];

    it.each(bindingCases)(
      'RED $name before updating the status',
      async ({ issueUrl, projectItemId, expectedStatusCode, items }) => {
        issueRepository.getAllIssues.mockResolvedValueOnce({
          issues: items,
          project,
          cacheUsed: false,
        });
        const response = await handleIntmux(context, {
          pjcode: 'acme',
          action: 'set_intmux',
          issueUrl,
          projectItemId,
        });
        expect(response.statusCode).toBe(expectedStatusCode);
        expect(hasErrorMessage(response.body)).toBe(true);
        expect(issueRepository.updateStatus).not.toHaveBeenCalled();
      },
    );

    it('PIN sets intmux when the issue URL matches the linked project item', async () => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: linkedProjectItemId,
            url: linkedIssueUrl,
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: linkedIssueUrl,
        projectItemId: linkedProjectItemId,
      });
      expect(response.statusCode).toBe(200);
    });
  });

  describe('handleTriage close contract', () => {
    const issueUrl = 'https://github.com/o/r/issues/1';
    const projectItemId = 'PVTI_close_contract';

    const requestTriage = async (
      action: string,
      targetUrl = issueUrl,
      consoleErrorReporter?: NonNullable<
        Parameters<typeof createWebServer>[0]['consoleErrorReporter']
      >,
    ): Promise<{ statusCode: number; body: unknown }> => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [projectItemFor(projectItemId, targetUrl)],
        project,
        cacheUsed: false,
      });
      const server = createWebServer({
        accessToken: 'close-contract-test-token',
        uiDistDir: path.join(baseDir, 'ui-dist'),
        consoleDataOutputDir: baseDir,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        issueRepository,
        consoleErrorReporter,
        resolveProject: context.resolveProject,
        isPjcodeConfigured: context.isPjcodeConfigured,
        isRepositoryConfigured: context.isRepositoryConfigured,
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      try {
        const address = server.address();
        if (address === null || typeof address === 'string') {
          throw new Error('server is not listening on a TCP port');
        }
        const payload = JSON.stringify({
          pjcode: 'acme',
          action,
          issueUrl: targetUrl,
          projectItemId,
          commentBody: 'Closing this issue',
        });
        return await new Promise((resolve, reject) => {
          const request = http.request(
            {
              host: '127.0.0.1',
              port: address.port,
              path: '/api/triage?k=close-contract-test-token',
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              },
            },
            (response) => {
              const chunks: Uint8Array[] = [];
              response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
              response.on('end', () => {
                const body: unknown = JSON.parse(
                  Buffer.concat(chunks).toString('utf8'),
                );
                resolve({
                  statusCode: response.statusCode ?? 0,
                  body,
                });
              });
              response.on('error', reject);
            },
          );
          request.on('error', reject);
          request.end(payload);
        });
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    };

    const expectCompletionCount = (expectedCount: number): void => {
      for (const tab of CONSOLE_DONE_TAB_NAMES) {
        expect(
          readDoneProjectItemIds(baseDir, 'acme', tab).filter(
            (itemId) => itemId === projectItemId,
          ),
        ).toHaveLength(expectedCount);
      }
      expect(countCloseEvents(baseDir, 'acme', Date.now())).toEqual({
        h1: expectedCount,
        h3: 0,
        h5: 0,
      });
    };

    it.each([
      { action: 'close', stateReason: 'completed', isPullRequest: false },
      {
        action: 'close_not_planned',
        stateReason: 'not_planned',
        isPullRequest: false,
      },
      { action: 'close', stateReason: 'completed', isPullRequest: true },
      {
        action: 'close_not_planned',
        stateReason: 'not_planned',
        isPullRequest: true,
      },
    ])(
      'preserves successful close responses, ordering, and completion for $action with pull request $isPullRequest',
      async ({ action, stateReason, isPullRequest }) => {
        const targetUrl = isPullRequest
          ? 'https://github.com/o/r/pull/1'
          : issueUrl;
        const response = await requestTriage(action, targetUrl);
        const anyClosedAtMs: unknown = expect.any(Number);
        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, closedAtMs: anyClosedAtMs },
        });
        const closeMethod = isPullRequest
          ? issueRepository.closePullRequest
          : issueRepository.closeIssueByUrl;
        expect(closeMethod).toHaveBeenCalledTimes(1);
        if (isPullRequest) {
          expect(closeMethod).toHaveBeenCalledWith(targetUrl);
          expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
        } else {
          expect(closeMethod).toHaveBeenCalledWith(targetUrl, stateReason);
          expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
        }
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
          targetUrl,
          'Closing this issue',
        );
        expect(
          issueRepository.createCommentByUrl.mock.invocationCallOrder[0],
        ).toBeLessThan(closeMethod.mock.invocationCallOrder[0]);
        expect(
          issueRepository.getIssueOrPullRequestState,
        ).not.toHaveBeenCalled();
        expectCompletionCount(1);
      },
    );

    it.each(
      [
        { action: 'close', stateReason: 'completed' },
        { action: 'close_not_planned', stateReason: 'not_planned' },
      ].flatMap(({ action, stateReason }) =>
        [
          {
            state: 'closed',
            observedReason: stateReason,
            readFails: false,
            expectedStatus: 200,
          },
          {
            state: 'open',
            observedReason: stateReason,
            readFails: false,
            expectedStatus: 502,
          },
          {
            state: 'closed',
            observedReason:
              stateReason === 'completed' ? 'not_planned' : 'completed',
            readFails: false,
            expectedStatus: 502,
          },
          {
            state: 'closed',
            observedReason: '',
            readFails: false,
            expectedStatus: 502,
          },
          {
            state: 'closed',
            observedReason: stateReason,
            readFails: true,
            expectedStatus: 502,
          },
        ].map((outcome) => ({ action, stateReason, ...outcome })),
      ),
    )(
      'returns success only for a confirmed issue close outcome: $action $state $observedReason read failure $readFails',
      async ({
        action,
        stateReason,
        state,
        observedReason,
        readFails,
        expectedStatus,
      }) => {
        const closeError = new Error('HTTP 502: close response failed');
        issueRepository.closeIssueByUrl.mockRejectedValue(closeError);
        if (readFails) {
          issueRepository.getIssueOrPullRequestState.mockRejectedValue(
            new Error('read-back failed'),
          );
        } else {
          issueRepository.getIssueOrPullRequestState.mockResolvedValue({
            state,
            stateReason: observedReason,
            merged: false,
            isPullRequest: false,
            title: 'Issue',
          });
        }

        const response = await requestTriage(action);

        const anyClosedAtMs: unknown = expect.any(Number);
        expect(response).toEqual({
          statusCode: expectedStatus,
          body:
            expectedStatus === 200
              ? { ok: true, closedAtMs: anyClosedAtMs }
              : { error: closeError.message },
        });
        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
          issueUrl,
          stateReason,
        );
        expect(
          issueRepository.getIssueOrPullRequestState,
        ).toHaveBeenCalledTimes(1);
        expect(issueRepository.getIssueOrPullRequestState).toHaveBeenCalledWith(
          issueUrl,
        );
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
        expect(
          issueRepository.createCommentByUrl.mock.invocationCallOrder[0],
        ).toBeLessThan(
          issueRepository.closeIssueByUrl.mock.invocationCallOrder[0],
        );
        expect(
          issueRepository.closeIssueByUrl.mock.invocationCallOrder[0],
        ).toBeLessThan(
          issueRepository.getIssueOrPullRequestState.mock
            .invocationCallOrder[0],
        );
        expectCompletionCount(expectedStatus === 200 ? 1 : 0);
      },
    );

    it.each(['close', 'close_not_planned'])(
      'preserves the original failure identity and no completion for $action',
      async (action) => {
        const closeError = new Error('HTTP 502: close failed');
        issueRepository.closeIssueByUrl.mockRejectedValue(closeError);
        issueRepository.getIssueOrPullRequestState.mockResolvedValue({
          state: 'open',
          stateReason: '',
          merged: false,
          isPullRequest: false,
          title: 'Issue',
        });
        await expect(
          handleTriage(context, {
            pjcode: 'acme',
            action,
            issueUrl,
            projectItemId,
          }),
        ).rejects.toBe(closeError);
        expectCompletionCount(0);
      },
    );

    it.each([
      { action: 'close', rateLimited: false },
      { action: 'close_not_planned', rateLimited: false },
      { action: 'close', rateLimited: true },
      { action: 'close_not_planned', rateLimited: true },
    ])(
      'acknowledges $action only when the failure is rate limited ($rateLimited)',
      async ({ action, rateLimited }) => {
        const resetAt = '2026-10-21T12:00:00Z';
        const closeError = rateLimited
          ? new GitHubRateLimitError('GitHub rate limit exceeded', resetAt)
          : new Error('HTTP 502: close failed');
        issueRepository.closeIssueByUrl.mockRejectedValue(closeError);
        issueRepository.getIssueOrPullRequestState.mockResolvedValue({
          state: 'open',
          stateReason: '',
          merged: false,
          isPullRequest: false,
          title: 'Issue',
        });
        const consoleErrorReporter = jest.fn(async () => {});
        const response = await requestTriage(
          action,
          issueUrl,
          consoleErrorReporter,
        );
        expect(response).toEqual(
          rateLimited
            ? { statusCode: 200, body: { ok: true, queued: true } }
            : { statusCode: 502, body: { error: closeError.message } },
        );
        if (rateLimited) {
          expect(
            JSON.parse(
              fs.readFileSync(
                path.join(baseDir, 'pressed-operation-queue.json'),
                'utf8',
              ),
            ),
          ).toEqual([
            expect.objectContaining({
              rateLimitResetAt: resetAt,
              args: [
                expect.objectContaining({
                  requestPath: '/api/triage',
                  body: {
                    pjcode: 'acme',
                    action,
                    issueUrl,
                    projectItemId,
                    commentBody: 'Closing this issue',
                  },
                }),
              ],
            }),
          ]);
          expect(consoleErrorReporter).not.toHaveBeenCalled();
        }
        expectCompletionCount(0);
      },
    );

    it.each(['close', 'close_not_planned'])(
      'does not close or record completion when the preceding comment fails for $action',
      async (action) => {
        const commentError = new Error('comment failed');
        issueRepository.createCommentByUrl.mockRejectedValue(commentError);
        await expect(
          handleTriage(context, {
            pjcode: 'acme',
            action,
            issueUrl,
            projectItemId,
            commentBody: 'Closing this issue',
          }),
        ).rejects.toBe(commentError);
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
        expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
        expect(
          issueRepository.getIssueOrPullRequestState,
        ).not.toHaveBeenCalled();
        expectCompletionCount(0);
      },
    );
  });

  describe('handleTriage', () => {
    it('posts the comment and overwrites the Status when the live Status moved to a value other than Preparation', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        status: 'Done',
      });

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        actionId: 'triage-stale-overwrite-1',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_stale_overwrite',
        expectedStatusName: 'Todo',
        statusName: 'Awaiting workspace',
        commentBody: 'handoff details',
      });

      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        'handoff details',
      );
      expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
      expect(response.statusCode).toBe(200);
      expect(response.body).toMatchObject({
        ok: true,
        commentPosted: true,
        statusSet: true,
      });
    });

    it('posts the comment when the Status is already the target status even though the expected status differs', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        status: 'Todo',
      });

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        actionId: 'triage-already-target-1',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_already_target',
        expectedStatusName: 'In Tmux by human',
        statusName: 'Todo',
        commentBody: 'handoff details',
      });

      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(response.statusCode).toBe(200);
      expect(response.body).toMatchObject({ ok: true, commentPosted: true });
    });

    it('posts the comment and overwrites the Status when the live Status is Awaiting workspace and differs from the expected Status', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        status: 'Awaiting workspace',
      });

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        actionId: 'triage-awaiting-stale-1',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_awaiting_stale',
        expectedStatusName: 'In Tmux by human',
        statusName: 'Todo',
        commentBody: 'handoff details',
      });

      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
      expect(response.statusCode).toBe(200);
      expect(response.body).toMatchObject({ ok: true, commentPosted: true });
    });

    it('reports the comment as posted when bookkeeping after the comment write fails', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        status: 'Todo',
      });
      const failingContext: ConsoleOperationContext = {
        ...context,
        patchItemIntoQueuedTab: jest.fn(() => {
          throw new Error('local tab file write failed');
        }),
      };

      const response = await handleTriage(failingContext, {
        pjcode: 'acme',
        action: 'set_status',
        actionId: 'triage-bookkeeping-fails-1',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_bookkeeping_fails',
        expectedStatusName: 'Todo',
        statusName: 'Awaiting workspace',
        commentBody: 'handoff details',
      });

      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(response.statusCode).toBe(502);
      expect(response.body).toMatchObject({
        commentPosted: true,
        statusSet: true,
      });
    });

    it('reports the comment as posted when the status step fails after the comment was created', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        status: 'Todo',
      });
      issueRepository.updateStatus.mockRejectedValue(
        new Error('GraphQL rate limit exceeded'),
      );

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        actionId: 'triage-status-fails-after-comment-1',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_status_fails',
        expectedStatusName: 'Todo',
        statusName: 'Awaiting workspace',
        commentBody: 'handoff details',
      });

      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(response.statusCode).toBe(502);
      expect(response.body).toMatchObject({
        commentPosted: true,
        statusSet: false,
      });
    });

    it('handles set_status with commentBody as one request and reports both completed steps', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        status: 'Todo',
      });
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        actionId: 'triage-action-1',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_atomic',
        expectedStatusName: 'Todo',
        statusName: 'Awaiting workspace',
        commentBody: 'handoff details',
      });

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        ok: true,
        commentPosted: true,
        statusSet: true,
      });
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        'handoff details',
      );
      expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    });

    it('sets the status when the combined comment step fails and the request opts in', async () => {
      project.status = {
        ...project.status,
        statuses: [
          ...project.status.statuses,
          {
            id: 'status_prep',
            name: 'Preparation',
            color: 'BLUE',
            description: '',
          },
        ],
      };
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        status: 'Awaiting Workspace',
      });
      const commentError = new Error('comment rejected with opt-in');
      issueRepository.createCommentByUrl.mockRejectedValueOnce(commentError);
      const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      try {
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action: 'set_status',
          actionId: 'triage-action-comment-failure-status-change',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_atomic_comment_failure_status_change',
          expectedStatusName: 'Awaiting Workspace',
          statusName: 'Preparation',
          commentBody: 'retry me after status change',
          setStatusWhenCommentFails: true,
        });

        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual({
          ok: false,
          commentPosted: false,
          statusSet: true,
          error: 'comment rejected with opt-in',
        });
        expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
        expect(consoleError).toHaveBeenCalledWith(
          '[handleTriage] upstream comment post failed:',
          expect.objectContaining({
            pjcode: 'acme',
            url: 'https://github.com/o/r/issues/1',
          }),
          commentError,
        );
      } finally {
        consoleError.mockRestore();
      }
    });

    it('returns commentPosted false and does not set status when the comment failure flag is absent', async () => {
      project.status = {
        ...project.status,
        statuses: [
          ...project.status.statuses,
          {
            id: 'status_prep',
            name: 'Preparation',
            color: 'BLUE',
            description: '',
          },
        ],
      };
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        status: 'Awaiting Workspace',
      });
      issueRepository.createCommentByUrl.mockRejectedValueOnce(
        new Error('comment rejected'),
      );

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        actionId: 'triage-action-comment-failure',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_atomic_comment_failure',
        expectedStatusName: 'Awaiting Workspace',
        statusName: 'Preparation',
        commentBody: 'retry me',
      });

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        ok: false,
        commentPosted: false,
        statusSet: false,
        error: 'comment rejected',
      });
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('remembers a posted comment when status update fails so retrying the action only retries status', async () => {
      const actionId = 'triage-action-status-failure-after-comment';
      issueRepository.updateStatus.mockRejectedValueOnce(
        new StaleProjectItemError('PVTI_status_failure_after_comment'),
      );
      const body = {
        pjcode: 'acme',
        action: 'set_status',
        actionId,
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_status_failure_after_comment',
        statusName: 'Todo',
        commentBody: 'retry status only',
      };

      const firstResponse = await handleTriage(context, body);
      const secondResponse = await handleTriage(context, body);

      expect(firstResponse.body).toMatchObject({ commentPosted: true });
      expect(secondResponse.body).toMatchObject({
        duplicate: true,
        commentPosted: true,
      });
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.updateStatus).toHaveBeenCalledTimes(2);
    });

    it('shares the in-flight result when identical set_status requests overlap', async () => {
      let releaseComment!: () => void;
      const commentReleased = new Promise<void>((resolve) => {
        releaseComment = resolve;
      });
      issueRepository.createCommentByUrl.mockImplementation(async () => {
        await commentReleased;
        return {
          id: 91,
          author: 'HiromiShikata',
          body: 'overlap once',
          createdAt: new Date('2026-06-19T12:00:00.000Z'),
        };
      });
      const body = {
        pjcode: 'acme',
        action: 'set_status',
        actionId: 'triage-overlap-action',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_overlap',
        statusName: 'Todo',
        commentBody: 'overlap once',
      };

      const firstResponsePromise = handleTriage(context, body);
      await Promise.resolve();
      const secondResponsePromise = handleTriage(context, body);
      releaseComment();
      const [firstResponse, secondResponse] = await Promise.all([
        firstResponsePromise,
        secondResponsePromise,
      ]);

      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(firstResponse.body).toMatchObject({
        commentPosted: true,
        statusSet: true,
      });
      expect(secondResponse.body).toMatchObject({
        duplicate: true,
        commentPosted: true,
        statusSet: true,
      });
    });

    it('logs the upstream error when the combined comment step fails', async () => {
      const commentError = new Error('comment upstream failed');
      issueRepository.createCommentByUrl.mockRejectedValueOnce(commentError);
      const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      try {
        await handleTriage(context, {
          pjcode: 'acme',
          action: 'set_status',
          actionId: 'triage-action-comment-error-log',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_comment_error_log',
          statusName: 'Todo',
          commentBody: 'log this failure',
        });

        expect(consoleError).toHaveBeenCalledWith(
          '[handleTriage] upstream comment post failed:',
          expect.objectContaining({
            pjcode: 'acme',
            url: 'https://github.com/o/r/issues/1',
          }),
          commentError,
        );
      } finally {
        consoleError.mockRestore();
      }
    });

    it('sets the status by name', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_d',
        statusName: 'Todo',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({
          itemId: 'PVTI_d',
          url: 'https://github.com/o/r/issues/1',
        }),
        'status_todo',
      );
      expect(issueRepository.get).not.toHaveBeenCalled();
      expectRecordedOnlyIn('PVTI_d', CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES);
    });

    it('keeps a status change out of the story-selected tabs', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_status_only',
        statusName: 'Todo',
      });
      expect(response.statusCode).toBe(200);
      expectRecordedOnlyIn(
        'PVTI_status_only',
        CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES,
      );
    });

    it('keeps a story change out of the status-selected tabs', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_story_only',
        storyOptionId: 'story_opt_1',
      });
      expect(response.statusCode).toBe(200);
      expectRecordedOnlyIn(
        'PVTI_story_only',
        CONSOLE_DONE_STORY_SELECTED_TAB_NAMES,
      );
    });

    it('returns storySetAtMs between the times before and after a successful set_story', async () => {
      const beforeMs = Date.now();
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_story_set_at',
        storyOptionId: 'story_opt_1',
      });
      const afterMs = Date.now();
      expect(response.statusCode).toBe(200);
      const storySetAtMs = storySetAtMsOf(response.body);
      expect(storySetAtMs).not.toBeNull();
      expect(response.body).toStrictEqual({ ok: true, storySetAtMs });
      expect(storySetAtMs).toBeGreaterThanOrEqual(beforeMs);
      expect(storySetAtMs).toBeLessThanOrEqual(afterMs);
    });

    it('does not return storySetAtMs when set_story fails with a non-stale error', async () => {
      issueRepository.updateStory.mockRejectedValueOnce(
        new Error('Network timeout'),
      );
      await expect(
        handleTriage(context, {
          pjcode: 'acme',
          action: 'set_story',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_story_set_fail',
          storyOptionId: 'story_opt_1',
        }),
      ).rejects.toThrow('Network timeout');
    });

    it('rejects an unknown status name', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_d',
        statusName: 'Nonexistent',
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('re-throws from set_status when updateStatus fails for a reason other than a stale project item', async () => {
      const otherError = new Error('some other failure');
      issueRepository.updateStatus.mockRejectedValueOnce(otherError);

      await expect(
        handleTriage(context, {
          pjcode: 'acme',
          action: 'set_status',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_d',
          statusName: 'Todo',
        }),
      ).rejects.toThrow('some other failure');
    });

    it('resolves with a 4xx response when updateStatus fails because the project item no longer exists on GitHub', async () => {
      issueRepository.updateStatus.mockRejectedValueOnce(
        new StaleProjectItemError('PVTI_stale'),
      );

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_stale',
        statusName: 'Todo',
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    });

    it('updateStatusByName applies the stale-status rule to a set_status write and logs one line for each skipped or overwritten operation', async () => {
      const projectWithTargets: Project = {
        ...project,
        status: {
          ...project.status,
          statuses: [
            ...project.status.statuses,
            {
              id: 'status_prep',
              name: 'Preparation',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'status_todo_by_human',
              name: 'Todo by human',
              color: 'BLUE',
              description: '',
            },
          ],
        },
      };
      const targetContext = contextForProject(projectWithTargets);
      const issueUrl = 'https://github.com/o/r/issues/1';
      const staleStatusLogLine = (
        outcome: 'skipped' | 'overwritten',
        statusAtTap: string | null,
        currentStatus: string | null,
        targetStatus: string,
      ): string =>
        `[console-operation] stale status operation ${outcome}: issue=${issueUrl} statusAtTap=${JSON.stringify(statusAtTap)} current=${JSON.stringify(currentStatus)} target=${JSON.stringify(targetStatus)}`;
      const testCases: {
        projectItemId: string;
        expectedStatusNamePresent: boolean;
        expectedStatusName: string | null;
        liveStatus: string | null;
        requestedStatusName: string;
        writeProceeds: boolean;
        expectedLogLine: string | null;
      }[] = [
        {
          projectItemId: 'PVTI_case1_changed_to_preparation_skipped',
          expectedStatusNamePresent: true,
          expectedStatusName: 'Awaiting Owner',
          liveStatus: 'Preparation',
          requestedStatusName: 'Todo by human',
          writeProceeds: false,
          expectedLogLine: staleStatusLogLine(
            'skipped',
            'Awaiting Owner',
            'Preparation',
            'Todo by human',
          ),
        },
        {
          projectItemId: 'PVTI_case2_changed_to_other_overwritten',
          expectedStatusNamePresent: true,
          expectedStatusName: 'Awaiting Owner',
          liveStatus: 'Awaiting workspace',
          requestedStatusName: 'Todo by human',
          writeProceeds: true,
          expectedLogLine: staleStatusLogLine(
            'overwritten',
            'Awaiting Owner',
            'Awaiting workspace',
            'Todo by human',
          ),
        },
        {
          projectItemId: 'PVTI_case2_changed_to_unset_overwritten',
          expectedStatusNamePresent: true,
          expectedStatusName: 'Awaiting Owner',
          liveStatus: null,
          requestedStatusName: 'Todo by human',
          writeProceeds: true,
          expectedLogLine: staleStatusLogLine(
            'overwritten',
            'Awaiting Owner',
            null,
            'Todo by human',
          ),
        },
        {
          projectItemId: 'PVTI_case2_changed_to_target_preparation',
          expectedStatusNamePresent: true,
          expectedStatusName: 'Awaiting workspace',
          liveStatus: 'Awaiting Owner',
          requestedStatusName: 'Preparation',
          writeProceeds: true,
          expectedLogLine: staleStatusLogLine(
            'overwritten',
            'Awaiting workspace',
            'Awaiting Owner',
            'Preparation',
          ),
        },
        {
          projectItemId: 'PVTI_case3_unchanged_written',
          expectedStatusNamePresent: true,
          expectedStatusName: 'Awaiting Owner',
          liveStatus: 'Awaiting Owner',
          requestedStatusName: 'Todo by human',
          writeProceeds: true,
          expectedLogLine: null,
        },
        {
          projectItemId: 'PVTI_case4_already_target_no_write',
          expectedStatusNamePresent: true,
          expectedStatusName: 'Awaiting Owner',
          liveStatus: 'Todo by human',
          requestedStatusName: 'Todo by human',
          writeProceeds: false,
          expectedLogLine: null,
        },
        {
          projectItemId: 'PVTI_no_expected_status_written',
          expectedStatusNamePresent: false,
          expectedStatusName: null,
          liveStatus: 'Preparation',
          requestedStatusName: 'Todo by human',
          writeProceeds: true,
          expectedLogLine: null,
        },
      ];
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      try {
        for (const testCase of testCases) {
          issueRepository.updateStatus.mockClear();
          logSpy.mockClear();
          issueRepository.getIssueByUrl.mockResolvedValue({
            ...issue,
            url: issueUrl,
            itemId: testCase.projectItemId,
            status: testCase.liveStatus,
          });
          const body: Record<string, unknown> = {
            pjcode: 'acme',
            action: 'set_status',
            issueUrl,
            projectItemId: testCase.projectItemId,
            statusName: testCase.requestedStatusName,
          };
          if (testCase.expectedStatusNamePresent) {
            body.expectedStatusName = testCase.expectedStatusName;
          }
          const response = await handleTriage(targetContext, body);
          expect(response.statusCode).toBe(200);
          if (testCase.writeProceeds) {
            expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
          } else {
            expect(issueRepository.updateStatus).not.toHaveBeenCalled();
          }
          if (testCase.expectedLogLine === null) {
            expect(logSpy).not.toHaveBeenCalled();
          } else {
            expect(logSpy).toHaveBeenCalledTimes(1);
            expect(logSpy).toHaveBeenCalledWith(testCase.expectedLogLine);
          }
        }
      } finally {
        logSpy.mockRestore();
      }
    });

    it('set_status with commentBody skips both the comment and the write when the Status moved to Preparation, and posts the comment and writes the target when it moved to another value', async () => {
      const projectWithTargets: Project = {
        ...project,
        status: {
          ...project.status,
          statuses: [
            ...project.status.statuses,
            {
              id: 'status_todo_by_human',
              name: 'Todo by human',
              color: 'BLUE',
              description: '',
            },
          ],
        },
      };
      const targetContext = contextForProject(projectWithTargets);
      const issueUrl = 'https://github.com/o/r/issues/1';
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      try {
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          url: issueUrl,
          itemId: 'PVTI_comment_skipped',
          status: 'Preparation',
        });
        const skippedResponse = await handleTriage(targetContext, {
          pjcode: 'acme',
          action: 'set_status',
          issueUrl,
          projectItemId: 'PVTI_comment_skipped',
          statusName: 'Todo by human',
          commentBody: 'a comment',
          expectedStatusName: 'Awaiting Owner',
        });
        expect(skippedResponse.statusCode).toBe(200);
        expect(skippedResponse.body).toEqual({ ok: true, statusSet: false });
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
        expect(issueRepository.updateStatus).not.toHaveBeenCalled();
        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(logSpy).toHaveBeenCalledWith(
          `[console-operation] stale status operation skipped: issue=${issueUrl} statusAtTap="Awaiting Owner" current="Preparation" target="Todo by human"`,
        );

        logSpy.mockClear();
        issueRepository.createCommentByUrl.mockClear();
        issueRepository.getIssueByUrl.mockClear();
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          url: issueUrl,
          itemId: 'PVTI_comment_overwritten',
          status: 'Awaiting workspace',
        });
        const overwrittenResponse = await handleTriage(targetContext, {
          pjcode: 'acme',
          action: 'set_status',
          issueUrl,
          projectItemId: 'PVTI_comment_overwritten',
          statusName: 'Todo by human',
          commentBody: 'a comment',
          expectedStatusName: 'Awaiting Owner',
        });
        expect(overwrittenResponse.statusCode).toBe(200);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
          issueUrl,
          'a comment',
        );
        expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(logSpy).toHaveBeenCalledWith(
          `[console-operation] stale status operation overwritten: issue=${issueUrl} statusAtTap="Awaiting Owner" current="Awaiting workspace" target="Todo by human"`,
        );
        expect(issueRepository.getIssueByUrl).toHaveBeenCalledTimes(2);
      } finally {
        logSpy.mockRestore();
      }
    });

    it('updateStatusByName treats a set_status write as success without writing when the live Status already equals the requested Status', async () => {
      const testCases: {
        projectItemId: string;
        expectedStatusName: string | null;
        liveStatus: string;
        requestedStatusName: string;
      }[] = [
        {
          projectItemId: 'PVTI_already_target_moved_by_worker',
          expectedStatusName: 'Awaiting Owner',
          liveStatus: 'Awaiting Workspace',
          requestedStatusName: 'Awaiting Workspace',
        },
        {
          projectItemId: 'PVTI_already_target_all_equal',
          expectedStatusName: 'Awaiting Workspace',
          liveStatus: 'Awaiting Workspace',
          requestedStatusName: 'Awaiting Workspace',
        },
        {
          projectItemId: 'PVTI_already_target_expected_unset',
          expectedStatusName: null,
          liveStatus: 'Awaiting Workspace',
          requestedStatusName: 'Awaiting Workspace',
        },
      ];
      for (const testCase of testCases) {
        issueRepository.updateStatus.mockClear();
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          url: 'https://github.com/o/r/issues/1',
          itemId: testCase.projectItemId,
          status: testCase.liveStatus,
        });
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action: 'set_status',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: testCase.projectItemId,
          statusName: testCase.requestedStatusName,
          expectedStatusName: testCase.expectedStatusName,
        });
        expect(response.body).not.toHaveProperty('error');
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateStatus).not.toHaveBeenCalled();
      }
    });

    it('updateStatusByName writes the set_status target when the live Status differs from both the expected Status and the requested Status', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/1',
        itemId: 'PVTI_differs_from_expected_and_target',
        status: 'Todo',
      });
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_differs_from_expected_and_target',
        statusName: 'Awaiting Workspace',
        expectedStatusName: 'Awaiting Owner',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    });

    it('updateStatusByName rejects a set_status write with a bad-gateway error naming the issue when the live issue cannot be loaded', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue(null);
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_live_issue_missing',
        statusName: 'Awaiting workspace',
        expectedStatusName: 'Preparation',
      });
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
      expect(response.statusCode).toBe(502);
      const errorMessage = errorMessageOf(response.body);
      expect(errorMessage).toContain('https://github.com/o/r/issues/1');
    });

    it('updateStatusByName reads the live Status via the cache-bypassing option so a worker-side status change made after the dashboard snapshot is not masked by a stale cache', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/1',
        itemId: 'PVTI_bypass_cache_check',
        status: 'Preparation',
      });
      await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_bypass_cache_check',
        statusName: 'Awaiting workspace',
        expectedStatusName: 'Preparation',
      });
      expect(issueRepository.getIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        { bypassCache: true },
      );
    });

    it('sets the story option', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_e',
        storyOptionId: 'story_opt_1',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStory).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'PVT_1' }),
        expect.objectContaining({ itemId: 'PVTI_e' }),
        'story_opt_1',
      );
      expect(issueRepository.get).not.toHaveBeenCalled();
      expectRecordedOnlyIn('PVTI_e', CONSOLE_DONE_STORY_SELECTED_TAB_NAMES);
    });

    it('snoozes for one day via updateNextActionDate', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'snooze_1day',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_f',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
      const call = issueRepository.updateNextActionDate.mock.calls[0];
      expect(call[0]).toBe('https://github.com/o/r/issues/1');
      expect(call[1]).toBe(project);
      expect(call[2]).toBeInstanceOf(Date);
      expectRecordedAcrossTabs('PVTI_f');
    });

    it.each([
      ['snooze_1day', 'PVTI_elapsed_1day'],
      ['snooze_2days', 'PVTI_elapsed_2days'],
      ['snooze_3days', 'PVTI_elapsed_3days'],
      ['snooze_5days', 'PVTI_elapsed_5days'],
      ['snooze_1week', 'PVTI_elapsed_1week'],
      ['snooze_1month', 'PVTI_elapsed_1month'],
    ] as const)(
      '%s posts one elapsed-time comment',
      async (action, projectItemId) => {
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action,
          issueUrl: 'https://github.com/HiromiShikata/r/issues/1',
          projectItemId,
          openedToActionMs: 192_000,
          elapsedAction: action,
        });

        expect(response.statusCode).toBe(200);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
          'https://github.com/HiromiShikata/r/issues/1',
          formatConsoleElapsedTimeLine({ openedToActionMs: 192_000, action }),
        );
      },
    );

    it('snoozes for one week via updateNextActionDate', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'snooze_1week',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_g',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
      expectRecordedAcrossTabs('PVTI_g');
    });

    it('performs an old-page request that carries only actionDescription and records no elapsed line', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'snooze_1day',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_elapsed_description_only',
        openedToActionMs: 192_000,
        actionDescription: '「+1日」を押しました',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it.each([
      ['an empty elapsedAction', { elapsedAction: '' }],
      ['a non-string elapsedAction', { elapsedAction: 5 }],
      [
        'a non-string elapsedValue',
        { elapsedAction: 'snooze_1day', elapsedValue: 5 },
      ],
    ])(
      'performs the operation and records no elapsed line for %s',
      async (_name, elapsed) => {
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action: 'snooze_1day',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_elapsed_malformed',
          openedToActionMs: 192_000,
          ...elapsed,
        });
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['a negative value', -1],
      ['a fractional value', 1.5],
      ['a string value', '5'],
      ['NaN', Number.NaN],
    ])(
      'rejects %s in openedToActionMs before performing the operation',
      async (_name, openedToActionMs) => {
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action: 'snooze_1day',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_elapsed_invalid_opened',
          openedToActionMs,
          elapsedAction: 'snooze_1day',
        });
        expect(response.statusCode).toBe(400);
        expect(response.body).toEqual({
          error: 'openedToActionMs must be a finite non-negative integer',
        });
        expect(issueRepository.updateNextActionDate).not.toHaveBeenCalled();
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      },
    );

    it('snoozes for one hour via updateNextActionHour', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T12:00:00Z'));
      try {
        const projectWithHour: Project = {
          ...project,
          nextActionHour: {
            name: 'Next Action Hour',
            fieldId: 'nahField',
            options: [],
          },
        };
        const response = await handleTriage(
          contextForProject(projectWithHour),
          {
            pjcode: 'acme',
            action: 'snooze_1hour',
            issueUrl: 'https://github.com/o/r/issues/1',
            projectItemId: 'PVTI_1h',
          },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionHour).toHaveBeenCalledTimes(1);
        const call = issueRepository.updateNextActionHour.mock.calls[0];
        expect(call[0]).toMatchObject({
          nextActionHour: { fieldId: 'nahField' },
        });
        expect(call[2]).toBe(13);
        expect(issueRepository.updateNextActionDate).not.toHaveBeenCalled();
        expectRecordedAcrossTabs('PVTI_1h');
      } finally {
        jest.useRealTimers();
      }
    });

    it('snoozes for three hours via updateNextActionHour', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T12:00:00Z'));
      try {
        const projectWithHour: Project = {
          ...project,
          nextActionHour: {
            name: 'Next Action Hour',
            fieldId: 'nahField',
            options: [],
          },
        };
        const response = await handleTriage(
          contextForProject(projectWithHour),
          {
            pjcode: 'acme',
            action: 'snooze_3hours',
            issueUrl: 'https://github.com/o/r/issues/1',
            projectItemId: 'PVTI_3h',
          },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionHour).toHaveBeenCalledTimes(1);
        const call = issueRepository.updateNextActionHour.mock.calls[0];
        expect(call[0]).toMatchObject({
          nextActionHour: { fieldId: 'nahField' },
        });
        expect(call[2]).toBe(15);
        expect(issueRepository.updateNextActionDate).not.toHaveBeenCalled();
        expectRecordedAcrossTabs('PVTI_3h');
      } finally {
        jest.useRealTimers();
      }
    });

    it('snoozes for six hours via updateNextActionHour', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T12:00:00Z'));
      try {
        const projectWithHour: Project = {
          ...project,
          nextActionHour: {
            name: 'Next Action Hour',
            fieldId: 'nahField',
            options: [],
          },
        };
        const response = await handleTriage(
          contextForProject(projectWithHour),
          {
            pjcode: 'acme',
            action: 'snooze_6hours',
            issueUrl: 'https://github.com/o/r/issues/1',
            projectItemId: 'PVTI_6h',
          },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionHour).toHaveBeenCalledTimes(1);
        const call = issueRepository.updateNextActionHour.mock.calls[0];
        expect(call[0]).toMatchObject({
          nextActionHour: { fieldId: 'nahField' },
        });
        expect(call[2]).toBe(18);
        expect(issueRepository.updateNextActionDate).not.toHaveBeenCalled();
        expectRecordedAcrossTabs('PVTI_6h');
      } finally {
        jest.useRealTimers();
      }
    });

    it('wraps snooze_3hours hour and sets nextActionDate when crossing midnight', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T22:00:00Z'));
      try {
        const projectWithHour: Project = {
          ...project,
          nextActionHour: {
            name: 'Next Action Hour',
            fieldId: 'nahField',
            options: [],
          },
        };
        const response = await handleTriage(
          contextForProject(projectWithHour),
          {
            pjcode: 'acme',
            action: 'snooze_3hours',
            issueUrl: 'https://github.com/o/r/issues/1',
            projectItemId: 'PVTI_3h_wrap',
          },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionHour).toHaveBeenCalledTimes(1);
        expect(
          issueRepository.updateNextActionHour.mock.calls[0][0],
        ).toMatchObject({ nextActionHour: { fieldId: 'nahField' } });
        expect(issueRepository.updateNextActionHour.mock.calls[0][2]).toBe(1);
        expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateNextActionDate.mock.calls[0][0]).toBe(
          'https://github.com/o/r/issues/1',
        );
        expect(
          issueRepository.updateNextActionDate.mock.calls[0][1],
        ).toMatchObject(projectWithHour);
        expect(issueRepository.updateNextActionDate.mock.calls[0][2]).toEqual(
          new Date('2026-01-02T00:00:00Z'),
        );
        expect(issueRepository.updateNextActionDate.mock.calls[0][3]).toBe(
          'PVTI_3h_wrap',
        );
        expectRecordedAcrossTabs('PVTI_3h_wrap');
      } finally {
        jest.useRealTimers();
      }
    });

    it('wraps snooze_1hour hour and sets nextActionDate when crossing midnight', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T23:00:00Z'));
      try {
        const projectWithHour: Project = {
          ...project,
          nextActionHour: {
            name: 'Next Action Hour',
            fieldId: 'nahField',
            options: [],
          },
        };
        const response = await handleTriage(
          contextForProject(projectWithHour),
          {
            pjcode: 'acme',
            action: 'snooze_1hour',
            issueUrl: 'https://github.com/o/r/issues/1',
            projectItemId: 'PVTI_1h_wrap',
          },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionHour).toHaveBeenCalledTimes(1);
        expect(
          issueRepository.updateNextActionHour.mock.calls[0][0],
        ).toMatchObject({ nextActionHour: { fieldId: 'nahField' } });
        expect(issueRepository.updateNextActionHour.mock.calls[0][2]).toBe(0);
        expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateNextActionDate.mock.calls[0][0]).toBe(
          'https://github.com/o/r/issues/1',
        );
        expect(
          issueRepository.updateNextActionDate.mock.calls[0][1],
        ).toMatchObject(projectWithHour);
        expect(issueRepository.updateNextActionDate.mock.calls[0][2]).toEqual(
          new Date('2026-01-02T00:00:00Z'),
        );
        expect(issueRepository.updateNextActionDate.mock.calls[0][3]).toBe(
          'PVTI_1h_wrap',
        );
        expectRecordedAcrossTabs('PVTI_1h_wrap');
      } finally {
        jest.useRealTimers();
      }
    });

    it('wraps snooze_6hours hour and sets nextActionDate when crossing midnight', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-01T20:00:00Z'));
      try {
        const projectWithHour: Project = {
          ...project,
          nextActionHour: {
            name: 'Next Action Hour',
            fieldId: 'nahField',
            options: [],
          },
        };
        const response = await handleTriage(
          contextForProject(projectWithHour),
          {
            pjcode: 'acme',
            action: 'snooze_6hours',
            issueUrl: 'https://github.com/o/r/issues/1',
            projectItemId: 'PVTI_6h_wrap',
          },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionHour).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateNextActionHour.mock.calls[0][2]).toBe(2);
        expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateNextActionDate.mock.calls[0][2]).toEqual(
          new Date('2026-01-02T00:00:00Z'),
        );
        expectRecordedAcrossTabs('PVTI_6h_wrap');
      } finally {
        jest.useRealTimers();
      }
    });

    it('snoozes for two days via updateNextActionDate', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'snooze_2days',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_2d',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
      const call = issueRepository.updateNextActionDate.mock.calls[0];
      expect(call[0]).toBe('https://github.com/o/r/issues/1');
      expect(call[1]).toBe(project);
      expect(call[2]).toBeInstanceOf(Date);
      expectRecordedAcrossTabs('PVTI_2d');
    });

    it('snoozes for three days via updateNextActionDate', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-10T00:00:00Z'));
      try {
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action: 'snooze_3days',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_3d',
        });
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
        const call = issueRepository.updateNextActionDate.mock.calls[0];
        expect(call[2]).toEqual(new Date('2026-01-13T00:00:00Z'));
        expectRecordedAcrossTabs('PVTI_3d');
      } finally {
        jest.useRealTimers();
      }
    });

    it('snoozes for five days via updateNextActionDate', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-10T00:00:00Z'));
      try {
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action: 'snooze_5days',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_5d',
        });
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
        const call = issueRepository.updateNextActionDate.mock.calls[0];
        expect(call[2]).toEqual(new Date('2026-01-15T00:00:00Z'));
        expectRecordedAcrossTabs('PVTI_5d');
      } finally {
        jest.useRealTimers();
      }
    });

    it('snoozes for one month via updateNextActionDate', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-15T10:00:00Z'));
      try {
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action: 'snooze_1month',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_1mo',
        });
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
        const call = issueRepository.updateNextActionDate.mock.calls[0];
        expect(call[2]).toEqual(new Date('2026-02-15T00:00:00Z'));
        expectRecordedAcrossTabs('PVTI_1mo');
      } finally {
        jest.useRealTimers();
      }
    });

    it('snoozes one month correctly at month end (Jan 31 → Feb 28)', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-01-31T10:00:00Z'));
      try {
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action: 'snooze_1month',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_1mo_end',
        });
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
        const call = issueRepository.updateNextActionDate.mock.calls[0];
        expect(call[2]).toEqual(new Date('2026-02-28T00:00:00Z'));
      } finally {
        jest.useRealTimers();
      }
    });

    it('snoozes one month crossing year boundary (Dec 15 → Jan 15)', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-15T10:00:00Z'));
      try {
        const response = await handleTriage(context, {
          pjcode: 'acme',
          action: 'snooze_1month',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_1mo_dec',
        });
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
        const call = issueRepository.updateNextActionDate.mock.calls[0];
        expect(call[2]).toEqual(new Date('2027-01-15T00:00:00Z'));
      } finally {
        jest.useRealTimers();
      }
    });

    it('returns 400 when snooze_1hour is used on a project without nextActionHour', async () => {
      const projectWithoutHour: Project = { ...project, nextActionHour: null };
      const response = await handleTriage(
        contextForProject(projectWithoutHour),
        {
          pjcode: 'acme',
          action: 'snooze_1hour',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_nah',
        },
      );
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateNextActionHour).not.toHaveBeenCalled();
    });

    it('returns 400 when snooze_3hours is used on a project without nextActionHour', async () => {
      const projectWithoutHour: Project = { ...project, nextActionHour: null };
      const response = await handleTriage(
        contextForProject(projectWithoutHour),
        {
          pjcode: 'acme',
          action: 'snooze_3hours',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_nah3',
        },
      );
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateNextActionHour).not.toHaveBeenCalled();
    });

    it('returns 400 when snooze_6hours is used on a project without nextActionHour', async () => {
      const projectWithoutHour: Project = { ...project, nextActionHour: null };
      const response = await handleTriage(
        contextForProject(projectWithoutHour),
        {
          pjcode: 'acme',
          action: 'snooze_6hours',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_nah6',
        },
      );
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateNextActionHour).not.toHaveBeenCalled();
    });

    it('closes an issue as completed via the triage close action', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
        commentBody: 'duplicate',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        'completed',
      );
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        'duplicate',
      );
      expectRecordedAcrossTabs('PVTI_h');
    });

    it('closes an issue as not planned via the triage close_not_planned action', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'close_not_planned',
        issueUrl: 'https://github.com/o/r/issues/2',
        projectItemId: 'PVTI_np',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/2',
        'not_planned',
      );
      expectRecordedAcrossTabs('PVTI_np');
    });

    it('closes a pull request via the triage close action without an invalid state_reason', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/pull/7',
        projectItemId: 'PVTI_prclose',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/7',
      );
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expectRecordedAcrossTabs('PVTI_prclose');
    });

    it('closes a pull request via the triage close_not_planned action through the pull-request close path', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'close_not_planned',
        issueUrl: 'https://github.com/o/r/pull/8',
        projectItemId: 'PVTI_prnp',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/8',
      );
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expectRecordedAcrossTabs('PVTI_prnp');
    });

    it('answers each triage close with the server time read after GitHub accepted the close', async () => {
      const closeStartedAtMs = Date.parse('2026-01-01T00:00:00.000Z');
      const closeAcceptedAtMs = Date.parse('2026-01-01T00:00:05.000Z');
      const cases: {
        action: 'close' | 'close_not_planned';
        issueUrl: string;
        closeKind: 'issue' | 'pull_request';
      }[] = [
        {
          action: 'close',
          issueUrl: 'https://github.com/o/r/issues/1',
          closeKind: 'issue',
        },
        {
          action: 'close_not_planned',
          issueUrl: 'https://github.com/o/r/issues/2',
          closeKind: 'issue',
        },
        {
          action: 'close',
          issueUrl: 'https://github.com/o/r/pull/7',
          closeKind: 'pull_request',
        },
        {
          action: 'close_not_planned',
          issueUrl: 'https://github.com/o/r/pull/8',
          closeKind: 'pull_request',
        },
      ];
      for (const testCase of cases) {
        jest.useFakeTimers().setSystemTime(closeStartedAtMs);
        try {
          const advanceClockWhenGitHubAcceptsClose =
            async (): Promise<void> => {
              jest.setSystemTime(closeAcceptedAtMs);
            };
          if (testCase.closeKind === 'issue') {
            issueRepository.closeIssueByUrl.mockImplementation(
              advanceClockWhenGitHubAcceptsClose,
            );
          } else {
            issueRepository.closePullRequest.mockImplementation(
              advanceClockWhenGitHubAcceptsClose,
            );
          }
          const response = await handleTriage(context, {
            pjcode: 'acme',
            action: testCase.action,
            issueUrl: testCase.issueUrl,
            projectItemId: `PVTI_close_${testCase.closeKind}_${testCase.action}`,
          });
          expect({
            issueUrl: testCase.issueUrl,
            statusCode: response.statusCode,
            body: response.body,
          }).toEqual({
            issueUrl: testCase.issueUrl,
            statusCode: 200,
            body: { ok: true, closedAtMs: closeAcceptedAtMs },
          });
        } finally {
          jest.useRealTimers();
        }
      }
    });

    it('rejects an unknown triage action', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'unknown',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
      });
      expect(response.statusCode).toBe(400);
    });

    it('rejects set_status without a status name', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
      });
      expect(response.statusCode).toBe(400);
    });

    it('sets the next action date to the given UTC day', async () => {
      const response = await handleTriage(contextForProject(project), {
        pjcode: 'acme',
        action: 'set_next_action_date',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_nad',
        nextActionDate: '2026-03-04',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateNextActionDate).toHaveBeenCalledTimes(1);
      const call = issueRepository.updateNextActionDate.mock.calls[0];
      expect(call[2].toISOString()).toBe('2026-03-04T00:00:00.000Z');
      expect(call[3]).toBe('PVTI_nad');
      expectRecordedAcrossTabs('PVTI_nad');
    });

    it.each([
      ['the field is missing', {}],
      ['the value is not YYYY-MM-DD', { nextActionDate: '2026/03/04' }],
      ['the day does not exist', { nextActionDate: '2026-02-30' }],
    ])('rejects set_next_action_date when %s', async (_label, extra) => {
      const response = await handleTriage(contextForProject(project), {
        pjcode: 'acme',
        action: 'set_next_action_date',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_nad_bad',
        ...extra,
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateNextActionDate).not.toHaveBeenCalled();
    });

    it('sets the next action hour via updateNextActionHour', async () => {
      const projectWithHour: Project = {
        ...project,
        nextActionHour: {
          name: 'Next Action Hour',
          fieldId: 'nahField',
          options: [],
        },
      };
      const response = await handleTriage(contextForProject(projectWithHour), {
        pjcode: 'acme',
        action: 'set_next_action_hour',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_nah',
        nextActionHour: 7,
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateNextActionHour).toHaveBeenCalledTimes(1);
      const call = issueRepository.updateNextActionHour.mock.calls[0];
      expect(call[0]).toMatchObject({
        nextActionHour: { fieldId: 'nahField' },
      });
      expect(call[2]).toBe(7);
      expectRecordedAcrossTabs('PVTI_nah');
    });

    it('records exactly one elapsed comment when set_next_action_hour is timed for HiromiShikata', async () => {
      const projectWithHour: Project = {
        ...project,
        nextActionHour: {
          name: 'Next Action Hour',
          fieldId: 'nahField',
          options: [],
        },
      };
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_nah_elapsed',
            url: 'https://github.com/HiromiShikata/r/issues/1',
            isPr: false,
          },
        ],
        project: projectWithHour,
        cacheUsed: false,
      });
      const response = await handleTriage(contextForProject(projectWithHour), {
        pjcode: 'acme',
        action: 'set_next_action_hour',
        issueUrl: 'https://github.com/HiromiShikata/r/issues/1',
        projectItemId: 'PVTI_nah_elapsed',
        nextActionHour: 9,
        openedToActionMs: 192_000,
        elapsedAction: 'snooze_1hour',
        elapsedValue: '9',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/HiromiShikata/r/issues/1',
        formatConsoleElapsedTimeLine({
          openedToActionMs: 192_000,
          action: 'snooze_1hour',
          value: '9',
        }),
      );
    });

    it.each([
      ['the hour is 24', { nextActionHour: 24 }],
      ['the hour is negative', { nextActionHour: -1 }],
      ['the hour is not an integer', { nextActionHour: 1.5 }],
      ['the hour is a string', { nextActionHour: '3' }],
      ['the hour is missing', {}],
    ])('rejects set_next_action_hour when %s', async (_label, extra) => {
      const projectWithHour: Project = {
        ...project,
        nextActionHour: {
          name: 'Next Action Hour',
          fieldId: 'nahField',
          options: [],
        },
      };
      const response = await handleTriage(contextForProject(projectWithHour), {
        pjcode: 'acme',
        action: 'set_next_action_hour',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_nah_bad',
        ...extra,
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateNextActionHour).not.toHaveBeenCalled();
    });

    it('rejects set_next_action_hour on a project without nextActionHour', async () => {
      const response = await handleTriage(
        contextForProject({ ...project, nextActionHour: null }),
        {
          pjcode: 'acme',
          action: 'set_next_action_hour',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_nah_none',
          nextActionHour: 7,
        },
      );
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateNextActionHour).not.toHaveBeenCalled();
    });

    it('clears the next action date when set_next_action_date has an empty value', async () => {
      const projectWithDate: Project = {
        ...project,
        nextActionDate: {
          name: 'Next Action Date',
          fieldId: 'nadField',
        },
      };
      const response = await handleTriage(contextForProject(projectWithDate), {
        pjcode: 'acme',
        action: 'set_next_action_date',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_nad_clear',
        nextActionDate: '',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
        projectWithDate,
        'nadField',
        expect.objectContaining({
          url: 'https://github.com/o/r/issues/1',
          itemId: 'PVTI_nad_clear',
        }),
      );
      expect(issueRepository.updateNextActionDate).not.toHaveBeenCalled();
      expectRecordedAcrossTabs('PVTI_nad_clear');
    });

    it('rejects set_next_action_date when the project has no nextActionDate field', async () => {
      const response = await handleTriage(
        contextForProject({ ...project, nextActionDate: null }),
        {
          pjcode: 'acme',
          action: 'set_next_action_date',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_nad_none',
          nextActionDate: '2026-03-04',
        },
      );
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateNextActionDate).not.toHaveBeenCalled();
      expect(issueRepository.clearProjectField).not.toHaveBeenCalled();
    });

    it('rejects clearing the next action date when the project has no nextActionDate field', async () => {
      const response = await handleTriage(
        contextForProject({ ...project, nextActionDate: null }),
        {
          pjcode: 'acme',
          action: 'set_next_action_date',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_nad_none',
          nextActionDate: '',
        },
      );
      expect(response.statusCode).toBe(400);
      expect(issueRepository.clearProjectField).not.toHaveBeenCalled();
    });

    it('clears the next action hour when set_next_action_hour has a null value', async () => {
      const hourProject = {
        ...project,
        nextActionHour: {
          name: 'Next Action Hour',
          fieldId: 'nahField',
          options: [],
        },
      };
      const response = await handleTriage(contextForProject(hourProject), {
        pjcode: 'acme',
        action: 'set_next_action_hour',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_nah_clear',
        nextActionHour: null,
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
        hourProject,
        'nahField',
        expect.objectContaining({
          url: 'https://github.com/o/r/issues/1',
          itemId: 'PVTI_nah_clear',
        }),
      );
      expect(issueRepository.updateNextActionHour).not.toHaveBeenCalled();
      expectRecordedAcrossTabs('PVTI_nah_clear');
    });

    it('rejects clearing the next action hour when the project has no nextActionHour field', async () => {
      const response = await handleTriage(
        contextForProject({ ...project, nextActionHour: null }),
        {
          pjcode: 'acme',
          action: 'set_next_action_hour',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_nah_none',
          nextActionHour: null,
        },
      );
      expect(response.statusCode).toBe(400);
      expect(issueRepository.clearProjectField).not.toHaveBeenCalled();
    });

    it('rejects set_story without a story option id', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
      });
      expect(response.statusCode).toBe(400);
    });

    it('rejects set_story when the project has no story field', async () => {
      const contextWithoutStory = contextForProject({
        ...project,
        story: null,
      });
      const response = await handleTriage(contextWithoutStory, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
        storyOptionId: 'story_opt_1',
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateStory).not.toHaveBeenCalled();
    });

    it('rejects a missing issueUrl', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        projectItemId: 'PVTI_h',
        statusName: 'Todo',
      });
      expect(response.statusCode).toBe(400);
    });

    it('sets the story using the request project item id without a GraphQL item fetch', async () => {
      issueRepository.get.mockResolvedValue(null);
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
        storyOptionId: 'story_opt_1',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.get).not.toHaveBeenCalled();
      expect(issueRepository.updateStory).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'PVT_1' }),
        expect.objectContaining({ itemId: 'PVTI_h' }),
        'story_opt_1',
      );
    });

    it('retries set_story with fresh project data when updateStory throws a stale node id error', async () => {
      const cachedStoryOption = {
        id: 'stale_opt',
        name: 'My story',
        color: 'BLUE' as const,
        description: '',
      };
      const cachedProject: Project = {
        ...project,
        story: {
          name: 'Story',
          fieldId: 'stale_field_id',
          databaseId: 1,
          stories: [cachedStoryOption],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const freshProject: Project = {
        ...cachedProject,
        story: {
          name: 'Story',
          fieldId: 'fresh_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'fresh_opt',
              name: 'My story',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const staleError = new Error(
        "Could not resolve to a node with the global id of 'stale_field_id'.",
      );
      issueRepository.updateStory
        .mockRejectedValueOnce(staleError)
        .mockResolvedValue(undefined);
      const getProject = jest.fn().mockResolvedValue(freshProject);
      const invalidateProject = jest.fn();
      const updateProjectCacheEntry = jest.fn();
      const contextWithFreshProject: ConsoleOperationContext = {
        ...contextForProject(cachedProject),
        resolveProjectRepository: () => ({
          getProject,
          updateStoryList: jest.fn(),
        }),
        invalidateProject,
        updateProjectCacheEntry,
      };

      const response = await handleTriage(contextWithFreshProject, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
        storyOptionId: 'stale_opt',
      });

      expect(response.statusCode).toBe(200);
      expect(getProject).toHaveBeenCalledWith('PVT_1');
      expect(issueRepository.updateStory).toHaveBeenCalledTimes(2);
      const [retryProjectArg, retryItemArg, retryOptionId] =
        issueRepository.updateStory.mock.calls[1];
      expect(retryProjectArg.story?.fieldId).toBe('fresh_field_id');
      expect(retryItemArg.itemId).toBe('PVTI_h');
      expect(retryOptionId).toBe('fresh_opt');
      expect(invalidateProject).not.toHaveBeenCalled();
      expect(updateProjectCacheEntry).toHaveBeenCalledWith(
        'acme',
        freshProject,
      );
    });

    it('re-throws from set_story when error is not a stale node id error', async () => {
      const cachedProject: Project = {
        ...project,
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          stories: [],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const networkError = new Error('Network timeout');
      issueRepository.updateStory.mockRejectedValueOnce(networkError);
      const contextWithProjectRepo: ConsoleOperationContext = {
        ...contextForProject(cachedProject),
        resolveProjectRepository: () => ({
          getProject: jest.fn(),
          updateStoryList: jest.fn(),
        }),
      };

      await expect(
        handleTriage(contextWithProjectRepo, {
          pjcode: 'acme',
          action: 'set_story',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_h',
          storyOptionId: 'story_opt_1',
        }),
      ).rejects.toThrow('Network timeout');
    });

    it('re-throws from set_story when resolveProjectRepository is null on stale node id error', async () => {
      const cachedProject: Project = {
        ...project,
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          stories: [],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const staleError = new Error(
        "Could not resolve to a node with the global id of 'storyField'.",
      );
      issueRepository.updateStory.mockRejectedValueOnce(staleError);

      await expect(
        handleTriage(contextForProject(cachedProject), {
          pjcode: 'acme',
          action: 'set_story',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_h',
          storyOptionId: 'story_opt_1',
        }),
      ).rejects.toThrow(
        "Could not resolve to a node with the global id of 'storyField'.",
      );
    });

    it('updates the in-memory cache with freshProject after stale-id retry without emptying it', async () => {
      const cachedStoryOption = {
        id: 'stale_opt',
        name: 'My story',
        color: 'BLUE' as const,
        description: '',
      };
      const cachedProject: Project = {
        ...project,
        story: {
          name: 'Story',
          fieldId: 'stale_field_id',
          databaseId: 1,
          stories: [cachedStoryOption],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const freshProject: Project = {
        ...cachedProject,
        story: {
          name: 'Story',
          fieldId: 'fresh_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'fresh_opt',
              name: 'My story',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const staleError = new Error(
        "Could not resolve to a node with the global id of 'stale_field_id'.",
      );
      issueRepository.updateStory
        .mockRejectedValueOnce(staleError)
        .mockResolvedValue(undefined);
      const loadProject = jest.fn().mockResolvedValue(cachedProject);
      const resolver = createConsoleProjectResolver(
        { acme: 'https://github.com/orgs/acme/projects/1' },
        loadProject,
      );
      await resolver.resolve('acme');

      const getProject = jest.fn().mockResolvedValue(freshProject);
      const contextWithRealResolver: ConsoleOperationContext = {
        ...context,
        resolveProject: resolver.resolve,
        invalidateProject: resolver.invalidate,
        updateProjectCacheEntry: resolver.updateEntry,
        resolveProjectRepository: () => ({
          getProject,
          updateStoryList: jest.fn(),
        }),
      };

      const response = await handleTriage(contextWithRealResolver, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
        storyOptionId: 'stale_opt',
      });

      expect(response.statusCode).toBe(200);
      const cachedBinding = await resolver.resolve('acme');
      expect(cachedBinding?.project.story?.fieldId).toBe('fresh_field_id');
      expect(loadProject).toHaveBeenCalledTimes(1);
    });

    it('rejects set_agent without an agentOptionId', async () => {
      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_agent',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
      });
      expect(response.statusCode).toBe(400);
    });

    it('rejects set_agent when the project has no agent field', async () => {
      const contextWithoutAgent = contextForProject({
        ...project,
        agent: null,
      });
      const response = await handleTriage(contextWithoutAgent, {
        pjcode: 'acme',
        action: 'set_agent',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
        agentOptionId: 'agent_opt_1',
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });

    it('sets the agent using the request issue url and project', async () => {
      const agentField = {
        name: 'Agent',
        fieldId: 'agentField',
        options: [
          {
            id: 'agent_opt_1',
            name: 'developer',
            color: 'GRAY' as const,
            description: '',
          },
        ],
      };
      const contextWithAgent = contextForProject({
        ...project,
        agent: agentField,
      });
      const response = await handleTriage(contextWithAgent, {
        pjcode: 'acme',
        action: 'set_agent',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_h',
        agentOptionId: 'agent_opt_1',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.setIssueAgentField).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        expect.objectContaining({ id: 'PVT_1', agent: agentField }),
        'agent_opt_1',
      );
    });

    it('calls patchItemIntoQueuedTab after set_status to Awaiting Workspace', async () => {
      const patchItemIntoQueuedTab = jest.fn();
      const awContext: ConsoleOperationContext = {
        ...context,
        patchItemIntoQueuedTab,
      };
      const response = await handleTriage(awContext, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_aw',
        statusName: 'Awaiting Workspace',
      });
      expect(response.statusCode).toBe(200);
      expect(patchItemIntoQueuedTab).toHaveBeenCalledWith(
        'acme',
        'PVTI_aw',
        'Awaiting workspace',
      );
    });

    it('calls patchItemIntoQueuedTab after set_status to Preparation', async () => {
      const projectWithPreparation: Project = {
        ...project,
        status: {
          ...project.status,
          statuses: [
            ...project.status.statuses,
            {
              id: 'status_prep',
              name: 'Preparation',
              color: 'BLUE',
              description: '',
            },
          ],
        },
      };
      const patchItemIntoQueuedTab = jest.fn();
      const prepContext: ConsoleOperationContext = {
        ...contextForProject(projectWithPreparation),
        patchItemIntoQueuedTab,
      };
      const response = await handleTriage(prepContext, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_prep',
        statusName: 'Preparation',
      });
      expect(response.statusCode).toBe(200);
      expect(patchItemIntoQueuedTab).toHaveBeenCalledWith(
        'acme',
        'PVTI_prep',
        'Preparation',
      );
    });

    it('does not call patchItemIntoQueuedTab when set_status changes to a non-queued status', async () => {
      const patchItemIntoQueuedTab = jest.fn();
      const todoContext: ConsoleOperationContext = {
        ...context,
        patchItemIntoQueuedTab,
      };
      const response = await handleTriage(todoContext, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_todo',
        statusName: 'Todo',
      });
      expect(response.statusCode).toBe(200);
      expect(patchItemIntoQueuedTab).not.toHaveBeenCalled();
    });
  });

  describe('handleTriage stale project item handling for snooze and set_agent branches', () => {
    const contextWithNextActionHour = (): ConsoleOperationContext =>
      contextForProject({
        ...project,
        nextActionHour: {
          name: 'Next Action Hour',
          fieldId: 'nahField',
          options: [],
        },
      });

    const contextWithAgentField = (): ConsoleOperationContext =>
      contextForProject({
        ...project,
        agent: {
          name: 'Agent',
          fieldId: 'agentField',
          options: [
            {
              id: 'agent_opt_1',
              name: 'developer',
              color: 'GRAY' as const,
              description: '',
            },
          ],
        },
      });

    it('resolves with a 4xx response when updateNextActionHour fails because the project item no longer exists on GitHub (snooze_1hour branch)', async () => {
      issueRepository.updateNextActionHour.mockRejectedValueOnce(
        new StaleProjectItemError('PVTI_hour_stale'),
      );

      const response = await handleTriage(contextWithNextActionHour(), {
        pjcode: 'acme',
        action: 'snooze_1hour',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_hour_stale',
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    });

    it('re-throws from snooze_1hour when updateNextActionHour fails for a reason other than a stale project item', async () => {
      const otherError = new Error('some other failure');
      issueRepository.updateNextActionHour.mockRejectedValueOnce(otherError);

      await expect(
        handleTriage(contextWithNextActionHour(), {
          pjcode: 'acme',
          action: 'snooze_1hour',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_hour_other',
        }),
      ).rejects.toThrow('some other failure');
    });

    it('resolves with a 4xx response when updateNextActionDate fails because the project item no longer exists on GitHub (snooze_1day branch)', async () => {
      issueRepository.updateNextActionDate.mockRejectedValueOnce(
        new StaleProjectItemError('PVTI_day_stale'),
      );

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'snooze_1day',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_day_stale',
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    });

    it('re-throws from snooze_1day when updateNextActionDate fails for a reason other than a stale project item', async () => {
      const otherError = new Error('some other failure');
      issueRepository.updateNextActionDate.mockRejectedValueOnce(otherError);

      await expect(
        handleTriage(context, {
          pjcode: 'acme',
          action: 'snooze_1day',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_day_other',
        }),
      ).rejects.toThrow('some other failure');
    });

    it('resolves with a 4xx response when updateNextActionDate fails because the project item no longer exists on GitHub (snooze_1month branch)', async () => {
      issueRepository.updateNextActionDate.mockRejectedValueOnce(
        new StaleProjectItemError('PVTI_month_stale'),
      );

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'snooze_1month',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_month_stale',
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    });

    it('re-throws from snooze_1month when updateNextActionDate fails for a reason other than a stale project item', async () => {
      const otherError = new Error('some other failure');
      issueRepository.updateNextActionDate.mockRejectedValueOnce(otherError);

      await expect(
        handleTriage(context, {
          pjcode: 'acme',
          action: 'snooze_1month',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_month_other',
        }),
      ).rejects.toThrow('some other failure');
    });

    it('resolves with a 4xx response when setIssueAgentField fails because the project item no longer exists on GitHub (set_agent branch)', async () => {
      issueRepository.setIssueAgentField.mockRejectedValueOnce(
        new StaleProjectItemError('PVTI_agent_stale'),
      );

      const response = await handleTriage(contextWithAgentField(), {
        pjcode: 'acme',
        action: 'set_agent',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_agent_stale',
        agentOptionId: 'agent_opt_1',
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    });

    it('re-throws from set_agent when setIssueAgentField fails for a reason other than a stale project item', async () => {
      const otherError = new Error('some other failure');
      issueRepository.setIssueAgentField.mockRejectedValueOnce(otherError);

      await expect(
        handleTriage(contextWithAgentField(), {
          pjcode: 'acme',
          action: 'set_agent',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_agent_other',
          agentOptionId: 'agent_opt_1',
        }),
      ).rejects.toThrow('some other failure');
    });
  });

  describe('close operations avoid loading the project via GraphQL', () => {
    let resolveProjectSpy: jest.Mock<
      Promise<ConsoleProjectBinding | null>,
      [string]
    >;
    let spiedContext: ConsoleOperationContext;

    beforeEach(() => {
      resolveProjectSpy = jest.fn(async (pjcode: string) =>
        pjcode === 'acme' ? { pjcode, project } : null,
      );
      spiedContext = {
        resolveIssueRepository: () => issueRepository,
        resolveProject: resolveProjectSpy,
        isPjcodeConfigured: (pjcode: string) => pjcode === 'acme',
        isRepositoryConfigured: () => true,
        consoleDataOutputDir: baseDir,
        issueAttachmentRepository: null,
        resolveProjectRepository: null,
        invalidateProject: null,
        updateProjectCacheEntry: null,
        patchItemIntoQueuedTab: null,
        resolveWorkflowProjectBinding: null,
        workflowRepositoryNameWithOwner: null,
      };
    });

    it('closes an issue via triage after resolving the project and checking it is the project item', async () => {
      const response = await handleTriage(spiedContext, {
        pjcode: 'acme',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_noproj_close',
        commentBody: 'duplicate',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        'completed',
      );
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        'duplicate',
      );
      expect(resolveProjectSpy).toHaveBeenCalledTimes(1);
      expect(resolveProjectSpy).toHaveBeenCalledWith('acme');
      expect(issueRepository.get).not.toHaveBeenCalled();
    });

    it('closes not planned via triage after resolving the project and checking it is the project item', async () => {
      const response = await handleTriage(spiedContext, {
        pjcode: 'acme',
        action: 'close_not_planned',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_noproj_np',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        'not_planned',
      );
      expect(resolveProjectSpy).toHaveBeenCalledTimes(1);
      expect(resolveProjectSpy).toHaveBeenCalledWith('acme');
    });

    it('closes a pull request via review after resolving the project and checking it is linked', async () => {
      const response = await handleReview(spiedContext, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_noproj_reviewclose',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
      expect(resolveProjectSpy).toHaveBeenCalledTimes(1);
      expect(resolveProjectSpy).toHaveBeenCalledWith('acme');
    });

    it('rejects a close whose pjcode is not configured without resolving the project', async () => {
      const response = await handleTriage(spiedContext, {
        pjcode: 'unconfigured',
        action: 'close',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_noproj_badpj',
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(resolveProjectSpy).not.toHaveBeenCalled();
    });

    it('sets intmux without a GraphQL item fetch while resolving the project', async () => {
      const response = await handleIntmux(spiedContext, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_needproj_intmux',
      });
      expect(response.statusCode).toBe(200);
      expect(resolveProjectSpy).toHaveBeenCalledTimes(1);
      expect(issueRepository.get).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({ itemId: 'PVTI_needproj_intmux' }),
        'status_intmux',
      );
    });

    it('resolves the project for set_status but performs no GraphQL item fetch', async () => {
      const response = await handleTriage(spiedContext, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_needproj_status',
        statusName: 'Todo',
      });
      expect(response.statusCode).toBe(200);
      expect(resolveProjectSpy).toHaveBeenCalledTimes(1);
      expect(issueRepository.get).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    });

    it('resolves the project for set_story but performs no GraphQL item fetch', async () => {
      const response = await handleTriage(spiedContext, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_needproj_story',
        storyOptionId: 'story_opt_1',
      });
      expect(response.statusCode).toBe(200);
      expect(resolveProjectSpy).toHaveBeenCalledTimes(1);
      expect(issueRepository.get).not.toHaveBeenCalled();
      expect(issueRepository.updateStory).toHaveBeenCalledTimes(1);
    });

    it('resolves the project for snooze and passes the item id without a GraphQL item fetch', async () => {
      const response = await handleTriage(spiedContext, {
        pjcode: 'acme',
        action: 'snooze_1day',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_needproj_snooze',
      });
      expect(response.statusCode).toBe(200);
      expect(resolveProjectSpy).toHaveBeenCalledTimes(1);
      expect(issueRepository.get).not.toHaveBeenCalled();
      const call = issueRepository.updateNextActionDate.mock.calls[0];
      expect(call[0]).toBe('https://github.com/o/r/issues/1');
      expect(call[1]).toBe(project);
      expect(call[2]).toBeInstanceOf(Date);
      expect(call[3]).toBe('PVTI_needproj_snooze');
    });
  });

  describe('handleIntmux', () => {
    it('sets the In Tmux by human status and records done', async () => {
      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_i',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({
          itemId: 'PVTI_i',
          url: 'https://github.com/o/r/issues/1',
        }),
        'status_intmux',
      );
      expect(issueRepository.get).not.toHaveBeenCalled();
      expectRecordedOnlyIn('PVTI_i', CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES);
    });

    it('rejects an unknown intmux action', async () => {
      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'unset_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_i',
      });
      expect(response.statusCode).toBe(400);
    });

    it('sets intmux using the request project item id without a GraphQL item fetch', async () => {
      issueRepository.get.mockResolvedValue(null);
      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_i',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.get).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({ itemId: 'PVTI_i' }),
        'status_intmux',
      );
    });

    it('rejects a missing issueUrl', async () => {
      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'set_intmux',
        projectItemId: 'PVTI_i',
      });
      expect(response.statusCode).toBe(400);
    });

    it('rejects a missing projectItemId', async () => {
      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
      });
      expect(response.statusCode).toBe(400);
    });

    it('rejects a missing action', async () => {
      const response = await handleIntmux(context, {
        pjcode: 'acme',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_i',
      });
      expect(response.statusCode).toBe(400);
    });

    it('updateStatusByName skips a set_intmux write when the live Status moved to Preparation and overwrites it otherwise', async () => {
      const testCases: {
        projectItemId: string;
        expectedStatusName: string;
        liveStatus: string;
        writeProceeds: boolean;
      }[] = [
        {
          projectItemId: 'PVTI_row9_mismatch_preparation_skipped',
          expectedStatusName: 'Awaiting Workspace',
          liveStatus: 'Preparation',
          writeProceeds: false,
        },
        {
          projectItemId: 'PVTI_row9b_mismatch_overwritten',
          expectedStatusName: 'Awaiting Workspace',
          liveStatus: 'Todo',
          writeProceeds: true,
        },
        {
          projectItemId: 'PVTI_row10_match',
          expectedStatusName: 'Awaiting Workspace',
          liveStatus: 'Awaiting Workspace',
          writeProceeds: true,
        },
      ];
      for (const testCase of testCases) {
        issueRepository.updateStatus.mockClear();
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          url: 'https://github.com/o/r/issues/1',
          itemId: testCase.projectItemId,
          status: testCase.liveStatus,
        });
        const response = await handleIntmux(context, {
          pjcode: 'acme',
          action: 'set_intmux',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: testCase.projectItemId,
          expectedStatusName: testCase.expectedStatusName,
        });
        expect(response.statusCode).toBe(200);
        if (testCase.writeProceeds) {
          expect(issueRepository.updateStatus).toHaveBeenCalled();
          expect(response.body).not.toMatchObject({ statusSet: false });
        } else {
          expect(issueRepository.updateStatus).not.toHaveBeenCalled();
          expect(response.body).toEqual({ ok: true, statusSet: false });
        }
      }
    });

    it('updateStatusByName treats a set_intmux write as success without writing when the live Status already equals In Tmux by human', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/1',
        itemId: 'PVTI_intmux_already_target',
        status: 'In Tmux by human',
      });
      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_intmux_already_target',
        expectedStatusName: 'Awaiting Workspace',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });
  });

  describe('per-project resolution', () => {
    it('rejects an operation whose body has no pjcode', async () => {
      const response = await handleTriage(context, {
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_k',
        statusName: 'Todo',
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('rejects an operation whose pjcode has no configured project', async () => {
      const response = await handleTriage(context, {
        pjcode: 'unknown-project',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_k',
        statusName: 'Todo',
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('records the .done exclusion under the resolved pjcode', async () => {
      const otherProject: Project = { ...project, id: 'PVT_other' };
      const multiContext: ConsoleOperationContext = {
        resolveIssueRepository: () => issueRepository,
        resolveProject: async (pjcode: string) => {
          if (pjcode === 'acme') {
            return { pjcode, project };
          }
          if (pjcode === 'globex') {
            return { pjcode, project: otherProject };
          }
          return null;
        },
        isPjcodeConfigured: (pjcode: string) =>
          pjcode === 'acme' || pjcode === 'globex',
        isRepositoryConfigured: () => true,
        consoleDataOutputDir: baseDir,
        issueAttachmentRepository: null,
        resolveProjectRepository: null,
        invalidateProject: null,
        updateProjectCacheEntry: null,
        patchItemIntoQueuedTab: null,
        resolveWorkflowProjectBinding: null,
        workflowRepositoryNameWithOwner: null,
      };
      const response = await handleTriage(multiContext, {
        pjcode: 'globex',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_x',
        statusName: 'Todo',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        otherProject,
        expect.objectContaining({ itemId: 'PVTI_x' }),
        'status_todo',
      );
      for (const tab of CONSOLE_DONE_STATUS_SELECTED_TAB_NAMES) {
        expect(readDoneProjectItemIds(baseDir, 'globex', tab)).toContain(
          'PVTI_x',
        );
      }
      for (const tab of CONSOLE_DONE_TAB_NAMES) {
        expect(readDoneProjectItemIds(baseDir, 'acme', tab)).not.toContain(
          'PVTI_x',
        );
      }
    });
  });

  describe('done recording skips when storage is not configured', () => {
    it('does not throw when consoleDataOutputDir is null', async () => {
      const noStorageContext: ConsoleOperationContext = {
        ...context,
        consoleDataOutputDir: null,
      };
      const response = await handleIntmux(noStorageContext, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_j',
      });
      expect(response.statusCode).toBe(200);
    });
  });

  describe('handleComment', () => {
    it('posts the comment immediately while its attachment remains pending', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-comment-immediate-'),
      );
      const uploadAttachment = jest.fn(
        () => new Promise<IssueAttachmentUploadResult[]>(() => undefined),
      );
      const attachmentOutbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      try {
        const stored = await attachmentOutbox.storeUpload(
          {
            issueOrPullRequestUrl: 'https://github.com/o/r/issues/1',
            fileName: 'image.png',
            content: new Uint8Array([1, 2, 3]),
          },
          uploadAttachment,
        );
        issueRepository.createCommentByUrl.mockResolvedValue({
          id: 41,
          author: 'HiromiShikata',
          body: `Text before image\n${stored.markdown}`,
          createdAt: new Date('2026-12-31T00:00:00.000Z'),
        });

        const response = await handleComment(
          { ...context, attachmentOutbox },
          {
            pjcode: 'acme',
            url: 'https://github.com/o/r/issues/1',
            body: `Text before image\n${stored.markdown}`,
          },
        );

        expect(response.body).not.toHaveProperty('deferred', true);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
          'https://github.com/o/r/issues/1',
          `Text before image\n${stored.markdown}`,
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('updates an existing comment immediately with a pending image and rewrites it after restart', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-comment-id-immediate-'),
      );
      let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
      const uploadAttachment = jest.fn(
        () =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      );
      const attachmentOutbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const issueUrl = 'https://github.com/o/r/issues/1';
      const issueForComment = {
        ...issue,
        org: 'o',
        repo: 'r',
        number: 1,
        url: issueUrl,
      };
      issueRepository.getIssueByUrl.mockResolvedValue(issueForComment);
      try {
        const stored = await attachmentOutbox.storeUpload(
          {
            issueOrPullRequestUrl: issueUrl,
            fileName: 'image.png',
            content: new Uint8Array([1, 2, 3]),
          },
          uploadAttachment,
        );
        const pendingBody = `before\n${stored.markdown}\nafter`;
        issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          {
            id: 41,
            author: 'HiromiShikata',
            body: pendingBody,
            createdAt: new Date(0),
          },
        ]);
        const response = await handleComment(
          { ...context, attachmentOutbox },
          { pjcode: 'acme', issueUrl, commentId: 41, body: pendingBody },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 41 },
          pendingBody,
        );

        resolveUpload([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image](https://github.com/user-attachments/image)',
          },
        ]);
        await waitForPersistedAttachmentMarkdown(
          directory,
          '![image](https://github.com/user-attachments/image)',
        );
        const restarted = new ConsoleAttachmentOutbox({ directory });
        await restarted.processDue({
          uploadAttachment,
          executeWrite: async (requestPath, body) => {
            if (requestPath !== '/api/comment')
              throw new Error(`unexpected request path: ${requestPath}`);
            return handleComment(
              { ...context, attachmentOutbox: restarted },
              body,
            );
          },
        });
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 41 },
          'before\n![image](https://github.com/user-attachments/image)\nafter',
        );
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledTimes(2);
      } finally {
        resolveUpload([]);
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('succeeds after posting when holding the later replacement fails', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-comment-hold-failure-'),
      );
      const attachmentOutbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const uploadAttachment = jest.fn(
        () => new Promise<IssueAttachmentUploadResult[]>(() => undefined),
      );
      const errorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      try {
        const stored = await attachmentOutbox.storeUpload(
          {
            issueOrPullRequestUrl: 'https://github.com/o/r/issues/1',
            fileName: 'image.png',
            content: new Uint8Array([1, 2, 3]),
          },
          uploadAttachment,
        );
        jest
          .spyOn(attachmentOutbox, 'deferCommentBodyUpdate')
          .mockRejectedValue(new Error('disk unavailable'));
        issueRepository.createCommentByUrl.mockResolvedValue({
          id: 41,
          author: 'HiromiShikata',
          body: `Text before image\n${stored.markdown}`,
          createdAt: new Date('2026-12-31T00:00:00.000Z'),
        });

        const response = await handleComment(
          { ...context, attachmentOutbox },
          {
            pjcode: 'acme',
            url: 'https://github.com/o/r/issues/1',
            body: `Text before image\n${stored.markdown}`,
          },
        );

        expect(response.statusCode).toBe(200);
        expect(response.body).toMatchObject({ ok: true });
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
        expect(errorSpy).toHaveBeenCalled();
      } finally {
        errorSpy.mockRestore();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('posts a comment and returns the created comment from the API response', async () => {
      issueRepository.createCommentByUrl.mockResolvedValue({
        id: 1,
        author: 'HiromiShikata',
        body: 'Please rebase onto the latest main branch.',
        createdAt: new Date('2026-06-17T09:03:27.000Z'),
      });
      const response = await handleComment(context, {
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        body: 'Please rebase onto the latest main branch.',
      });
      expect(response.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
        'Please rebase onto the latest main branch.',
      );
      expect(
        issueRepository.getIssueOrPullRequestComments,
      ).not.toHaveBeenCalled();
      expect(response.body).toEqual({
        ok: true,
        comment: {
          id: 1,
          author: 'HiromiShikata',
          body: 'Please rebase onto the latest main branch.',
          createdAt: '2026-06-17T09:03:27.000Z',
        },
      });
    });

    it('returns comment data directly without a second fetch', async () => {
      issueRepository.createCommentByUrl.mockResolvedValue({
        id: 2,
        author: 'github-actions',
        body: 'A first comment on this issue.',
        createdAt: new Date('2026-06-17T08:00:00.000Z'),
      });
      const response = await handleComment(context, {
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        body: 'A first comment on this issue.',
      });
      expect(response.statusCode).toBe(200);
      expect(
        issueRepository.getIssueOrPullRequestComments,
      ).not.toHaveBeenCalled();
      expect(response.body).toEqual({
        ok: true,
        comment: {
          id: 2,
          author: 'github-actions',
          body: 'A first comment on this issue.',
          createdAt: '2026-06-17T08:00:00.000Z',
        },
      });
    });

    it('rejects when url is missing', async () => {
      const response = await handleComment(context, {
        pjcode: 'acme',
        body: 'A comment without a target url.',
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('rejects when body is missing', async () => {
      const response = await handleComment(context, {
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
      });
      expect(response.statusCode).toBe(400);
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('returns 200 with ok false and the error message when upstream comment creation fails', async () => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      issueRepository.createCommentByUrl.mockRejectedValue(
        new Error('HTTP 403 forbidden'),
      );
      const response = await handleComment(context, {
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        body: 'ok',
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ ok: false, error: 'HTTP 403 forbidden' });
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[handleComment] upstream comment post failed:',
        { pjcode: 'acme', url: 'https://github.com/o/r/issues/1' },
        expect.any(Error),
      );
      consoleErrorSpy.mockRestore();
    });

    it('returns 200 with rateLimitResetAt when upstream throws GitHubRateLimitError', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      issueRepository.createCommentByUrl.mockRejectedValue(
        new GitHubRateLimitError(
          'HTTP 403 GitHub API rate limit exceeded',
          '2026-09-05T15:20:00.000Z',
        ),
      );
      const response = await handleComment(context, {
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        body: 'ok',
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        ok: false,
        error: 'HTTP 403 GitHub API rate limit exceeded',
        rateLimitResetAt: '2026-09-05T15:20:00.000Z',
      });
      jest.restoreAllMocks();
    });

    it('acknowledges a queued comment and stores the write', async () => {
      const rateLimitError = new GitHubRateLimitError(
        'HTTP 403 GitHub API rate limit exceeded',
        '2026-09-05T15:20:00.000Z',
      );
      const queuedItems: RateLimitQueuedWrite[] = [];
      const queue: RateLimitWriteQueue = {
        append: (item) => queuedItems.push(item),
        list: () => queuedItems,
        update: () => undefined,
        remove: () => undefined,
        deadLetter: () => undefined,
      };
      issueRepository.createCommentByUrl.mockRejectedValue(rateLimitError);
      const queuedRepository = wrapWithRateLimitWriteQueue({
        target: issueRepository,
        methodNames: ['createCommentByUrl'],
        tokenKey: 'owner-token',
        queue,
        now: () => new Date('2026-09-05T15:19:00.000Z'),
        log: () => undefined,
      });
      const body = {
        actionId: 'queued-comment-action',
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        body: 'ok',
      };

      const response = await handleComment(
        { ...context, resolveIssueRepository: () => queuedRepository },
        body,
      );

      expect(response).toEqual({
        statusCode: 200,
        body: { ok: true, queued: true },
      });
      expect(queue.list()).toEqual([
        expect.objectContaining({ method: 'createCommentByUrl' }),
      ]);
    });

    it('logs a warning and uses null pjcode when pjcode is absent from the request body', async () => {
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => {});
      issueRepository.createCommentByUrl.mockResolvedValue({
        id: 3,
        author: 'bot',
        body: 'ok',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const response = await handleComment(context, {
        url: 'https://github.com/o/r/issues/1',
        body: 'ok',
      });
      expect(response.statusCode).toBe(200);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        '[handleComment] pjcode absent in request body',
        { url: 'https://github.com/o/r/issues/1' },
      );
      consoleWarnSpy.mockRestore();
    });
  });

  describe('handleReviewComment', () => {
    const validRequest = {
      pjcode: 'acme',
      url: 'https://github.com/o/r/pull/1',
      path: 'src/index.ts',
      line: 42,
      side: 'RIGHT',
      body: 'Consider extracting this into a helper.',
    };

    it('creates a line-anchored review comment on the pull request', async () => {
      const response = await handleReviewComment(context, validRequest);
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ ok: true });
      expect(
        issueRepository.createPullRequestReviewComment,
      ).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
        'src/index.ts',
        42,
        'RIGHT',
        'Consider extracting this into a helper.',
      );
    });

    it('rejects when url is missing', async () => {
      const response = await handleReviewComment(context, {
        ...validRequest,
        url: '',
      });
      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.createPullRequestReviewComment,
      ).not.toHaveBeenCalled();
    });

    it('rejects when path is missing', async () => {
      const response = await handleReviewComment(context, {
        ...validRequest,
        path: '',
      });
      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.createPullRequestReviewComment,
      ).not.toHaveBeenCalled();
    });

    it('rejects when line is not a positive integer', async () => {
      const response = await handleReviewComment(context, {
        ...validRequest,
        line: 0,
      });
      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.createPullRequestReviewComment,
      ).not.toHaveBeenCalled();
    });

    it('rejects when side is not LEFT or RIGHT', async () => {
      const response = await handleReviewComment(context, {
        ...validRequest,
        side: 'CENTER',
      });
      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.createPullRequestReviewComment,
      ).not.toHaveBeenCalled();
    });

    it('rejects when body is missing', async () => {
      const response = await handleReviewComment(context, {
        ...validRequest,
        body: '',
      });
      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.createPullRequestReviewComment,
      ).not.toHaveBeenCalled();
    });

    it('surfaces the GitHub error message when the comment cannot be created', async () => {
      issueRepository.createPullRequestReviewComment.mockRejectedValue(
        new Error(
          'Failed to create review comment on PR https://github.com/o/r/pull/1: Validation Failed: line must be part of the diff',
        ),
      );
      const response = await handleReviewComment(context, validRequest);
      expect(response.statusCode).toBe(502);
      expect(response.body).toEqual({
        error:
          'Failed to create review comment on PR https://github.com/o/r/pull/1: Validation Failed: line must be part of the diff',
      });
    });
  });

  describe('handleAttachmentUpload', () => {
    const uploadContext = (
      uploadAttachment: (request: {
        issueOrPullRequestUrl: string;
        fileName: string;
        content: Uint8Array;
      }) => Promise<string>,
    ): ConsoleOperationContext => ({
      ...context,
      issueAttachmentRepository: { uploadAttachment },
    });

    it('uploads the decoded file and returns the markdown', async () => {
      const received: {
        issueOrPullRequestUrl: string;
        fileName: string;
        content: Uint8Array;
      }[] = [];
      const response = await handleAttachmentUpload(
        uploadContext(async (request) => {
          received.push(request);
          return '![shot](https://github.com/user-attachments/assets/abc)';
        }),
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          fileName: 'shot.png',
          contentBase64: Buffer.from([1, 2, 3]).toString('base64'),
        },
      );
      expect(response).toEqual({
        statusCode: 200,
        body: {
          ok: true,
          markdown: '![shot](https://github.com/user-attachments/assets/abc)',
        },
      });
      expect(received).toHaveLength(1);
      expect(received[0].issueOrPullRequestUrl).toBe(
        'https://github.com/o/r/issues/1',
      );
      expect(received[0].fileName).toBe('shot.png');
      expect(Array.from(received[0].content)).toEqual([1, 2, 3]);
    });

    it('rejects a request without a url', async () => {
      const response = await handleAttachmentUpload(
        uploadContext(async () => 'unused'),
        { pjcode: 'acme', fileName: 'shot.png', contentBase64: 'AAEC' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'url is required' },
      });
    });

    it('rejects a url that is not a github issue or pull request url', async () => {
      const response = await handleAttachmentUpload(
        uploadContext(async () => 'unused'),
        {
          pjcode: 'acme',
          url: 'https://example.com/o/r/issues/1; rm -rf /',
          fileName: 'shot.png',
          contentBase64: 'AAEC',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'url must be a github issue or pull request url' },
      });
    });

    it('rejects a request without a fileName', async () => {
      const response = await handleAttachmentUpload(
        uploadContext(async () => 'unused'),
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          contentBase64: 'AAEC',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'fileName is required' },
      });
    });

    it('rejects a request without contentBase64', async () => {
      const response = await handleAttachmentUpload(
        uploadContext(async () => 'unused'),
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          fileName: 'shot.png',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'contentBase64 is required' },
      });
    });

    it('reports that upload is not configured when no repository is wired', async () => {
      const response = await handleAttachmentUpload(
        { ...context, issueAttachmentRepository: null },
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          fileName: 'shot.png',
          contentBase64: 'AAEC',
        },
      );
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'attachment upload is not configured' },
      });
    });

    it('accepts a valid github url for a newly created issue not yet in the console list files', async () => {
      const received: {
        issueOrPullRequestUrl: string;
        fileName: string;
        content: Uint8Array;
      }[] = [];
      const response = await handleAttachmentUpload(
        uploadContext(async (request) => {
          received.push(request);
          return '![shot](https://github.com/user-attachments/assets/new)';
        }),
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/9999',
          fileName: 'shot.png',
          contentBase64: Buffer.from([1, 2, 3]).toString('base64'),
        },
      );
      expect(response).toEqual({
        statusCode: 200,
        body: {
          ok: true,
          markdown: '![shot](https://github.com/user-attachments/assets/new)',
        },
      });
      expect(received).toHaveLength(1);
      expect(received[0].issueOrPullRequestUrl).toBe(
        'https://github.com/o/r/issues/9999',
      );
    });

    it('rejects a batch request whose file has an empty contentBase64 with HTTP 400 and does not call the repository', async () => {
      const uploadAttachment = jest.fn(async () => 'unused');
      const response = await handleAttachmentUpload(
        uploadContext(uploadAttachment),
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          files: [{ fileName: 'empty.txt', contentBase64: '' }],
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'files must contain fileName and contentBase64' },
      });
      expect(uploadAttachment).not.toHaveBeenCalled();
    });

    it('rejects a batch request without files with HTTP 400', async () => {
      const response = await handleAttachmentUpload(
        uploadContext(async () => 'unused'),
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          files: [],
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'files is required' },
      });
    });

    it('returns the batch results unchanged, including the permanent flag of each failed file', async () => {
      const results: IssueAttachmentUploadResult[] = [
        {
          fileName: 'ok.png',
          status: 'uploaded',
          markdown: '![ok.png](https://github.com/user-attachments/assets/a)',
        },
        {
          fileName: 'huge.png',
          status: 'failed',
          error:
            'asset upload policy request to https://github.com/upload/policies/assets failed with HTTP 422',
          permanent: true,
        },
        {
          fileName: 'limited.png',
          status: 'failed',
          error: 'rate-limited (HTTP 429)',
          permanent: false,
        },
      ];
      const response = await handleAttachmentUpload(
        {
          ...context,
          issueAttachmentRepository: {
            uploadAttachment: async () => results,
          },
        },
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          files: [
            { fileName: 'ok.png', contentBase64: 'AQ==' },
            { fileName: 'huge.png', contentBase64: 'Ag==' },
            { fileName: 'limited.png', contentBase64: 'Aw==' },
          ],
        },
      );
      expect(response).toEqual({
        statusCode: 200,
        body: { ok: true, results },
      });
    });

    it('returns the rate-limited flag and the retry-not-before time of each failed file in the response body', async () => {
      const retryNotBeforeEpochMs = Date.UTC(2026, 11, 8, 3, 30, 0);
      const results: IssueAttachmentUploadResult[] = [
        {
          fileName: 'limited.png',
          status: 'failed',
          error: 'rate-limited (HTTP 429)',
          permanent: false,
          rateLimited: true,
          retryNotBeforeEpochMs,
        },
        {
          fileName: 'broken.png',
          status: 'failed',
          error: 'HTTP 500',
          permanent: false,
        },
      ];
      const response = await handleAttachmentUpload(
        {
          ...context,
          issueAttachmentRepository: {
            uploadAttachment: async () => results,
          },
        },
        {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          files: [
            { fileName: 'limited.png', contentBase64: 'AQ==' },
            { fileName: 'broken.png', contentBase64: 'Ag==' },
          ],
        },
      );
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(JSON.stringify(response.body))).toEqual({
        ok: true,
        results: [
          {
            fileName: 'limited.png',
            status: 'failed',
            error: 'rate-limited (HTTP 429)',
            permanent: false,
            rateLimited: true,
            retryNotBeforeEpochMs,
          },
          {
            fileName: 'broken.png',
            status: 'failed',
            error: 'HTTP 500',
            permanent: false,
          },
        ],
      });
    });

    it('sends triage text and the status change immediately with an image placeholder', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-triage-placeholder-'),
      );
      let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
      const uploadAttachment = jest.fn(
        () =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      );
      const attachmentOutbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      try {
        const nextContext: ConsoleOperationContext = {
          ...context,
          attachmentOutbox,
          issueAttachmentRepository: { uploadAttachment },
        };
        const upload = await handleAttachmentUpload(nextContext, {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          files: [{ fileName: 'image.png', contentBase64: 'AQI=' }],
        });
        const [placeholder] = uploadPlaceholderResultsOf(upload.body);
        if (placeholder.status !== 'uploaded')
          throw new Error('upload result has no placeholder status');
        const response = await handleTriage(nextContext, {
          pjcode: 'acme',
          action: 'set_status',
          actionId: 'triage-immediate-placeholder',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_d',
          statusName: 'Todo',
          commentBody: `Before\n${placeholder.markdown}\nAfter`,
        });

        expect(response.body).toMatchObject({ ok: true });
        expect(response.body).not.toHaveProperty('deferred');
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
          'https://github.com/o/r/issues/1',
          expect.stringContaining(placeholder.markdown),
        );
        expect(issueRepository.updateStatus).toHaveBeenCalledWith(
          project,
          expect.objectContaining({ itemId: 'PVTI_d' }),
          'status_todo',
        );
      } finally {
        resolveUpload([]);
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('sends review text and its status change immediately with an image placeholder', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-review-placeholder-'),
      );
      let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
      const uploadAttachment = jest.fn(
        () =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      );
      const attachmentOutbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const prUrl = 'https://github.com/o/r/pull/1';
      try {
        const nextContext: ConsoleOperationContext = {
          ...context,
          attachmentOutbox,
          issueAttachmentRepository: { uploadAttachment },
        };
        issueRepository.getAllIssues.mockResolvedValueOnce({
          issues: [projectItemFor('PVTI_review_placeholder', prUrl, true)],
          project,
          cacheUsed: false,
        });
        const upload = await handleAttachmentUpload(nextContext, {
          pjcode: 'acme',
          url: prUrl,
          files: [{ fileName: 'image.png', contentBase64: 'AQI=' }],
        });
        const [placeholder] = uploadPlaceholderResultsOf(upload.body);
        if (placeholder.status !== 'uploaded')
          throw new Error('upload result has no placeholder status');
        issueRepository.requestChangesWithInlineComment.mockResolvedValue([
          { kind: 'issue', id: 601 },
        ]);
        const response = await handleReview(nextContext, {
          pjcode: 'acme',
          action: 'request_changes',
          actionId: 'review-immediate-placeholder',
          prUrl,
          projectItemId: 'PVTI_review_placeholder',
          commentBody: `Before\n${placeholder.markdown}\nAfter`,
        });

        expect(response.body).toMatchObject({ ok: true });
        expect(response.body).not.toHaveProperty('deferred');
        expect(
          issueRepository.requestChangesWithInlineComment,
        ).toHaveBeenCalledWith(
          prUrl,
          null,
          expect.stringContaining(placeholder.markdown),
          null,
        );
        expect(issueRepository.updateStatus).toHaveBeenCalledWith(
          project,
          expect.objectContaining({ itemId: 'PVTI_review_placeholder' }),
          'status_aw',
        );
      } finally {
        resolveUpload([]);
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it.each(['close', 'unnecessary', 'request_changes'] as const)(
      'replaces the pending image in the %s review comment without reposting it',
      async (action) => {
        const directory = fs.mkdtempSync(
          path.join(os.tmpdir(), `console-review-${action}-replacement-`),
        );
        let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
        const uploadAttachment = jest.fn(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveUpload = resolve;
            }),
        );
        const attachmentOutbox = new ConsoleAttachmentOutbox({
          directory,
          inlineUploadWaitMs: 0,
        });
        const prUrl = 'https://github.com/o/r/pull/1';
        const issueUrl = 'https://github.com/o/r/issues/1';
        const projectItemId = `PVTI_review_${action}`;
        const elapsedAction = formatConsoleElapsedTimeLine({
          openedToActionMs: 192_000,
          action,
        });
        try {
          const nextContext: ConsoleOperationContext = {
            ...context,
            attachmentOutbox,
            issueAttachmentRepository: { uploadAttachment },
          };
          issueRepository.getAllIssues.mockResolvedValue({
            issues: [
              projectItemFor(
                projectItemId,
                action === 'request_changes' ? prUrl : issueUrl,
                action === 'request_changes',
              ),
            ],
            project,
            cacheUsed: false,
          });
          issueRepository.findRelatedOpenPRs.mockResolvedValue([
            {
              url: prUrl,
              branchName: null,
              createdAt: new Date(0),
              isDraft: false,
              isConflicted: false,
              mergeable: 'MERGEABLE',
              isPassedAllCiJob: true,
              isCiStateSuccess: true,
              isBranchOutOfDate: false,
              isResolvedAllReviewComments: true,
              missingRequiredCheckNames: [],
              reviewDecision: null,
              ciStatusAvailability: 'AVAILABLE',
            },
          ]);
          issueRepository.getIssueByUrl.mockResolvedValue({
            ...issue,
            org: 'o',
            repo: 'r',
            number: 1,
            url: issueUrl,
            labels: [],
          });
          issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
            ...issue,
            org: 'o',
            repo: 'r',
            number: 1,
            url: issueUrl,
            labels: [],
          });
          const upload = await handleAttachmentUpload(nextContext, {
            pjcode: 'acme',
            url: prUrl,
            files: [{ fileName: 'image.png', contentBase64: 'AQI=' }],
          });
          const [placeholder] = uploadPlaceholderResultsOf(upload.body);
          if (placeholder.status !== 'uploaded')
            throw new Error('upload result has no placeholder status');
          issueRepository.createCommentByUrl.mockResolvedValue({
            id: 1,
            author: 'authenticated-user',
            body: '',
            createdAt: new Date(0),
          });
          if (action === 'request_changes')
            issueRepository.requestChangesWithInlineComment.mockResolvedValue([
              { kind: 'reviewSummary', id: 1 },
              { kind: 'review', id: 2 },
            ]);
          const response = await handleReview(nextContext, {
            pjcode: 'acme',
            action,
            actionId: `review-${action}-replacement`,
            prUrl,
            issueUrl: action === 'request_changes' ? undefined : issueUrl,
            projectItemId,
            commentBody: `Before\n${placeholder.markdown}\nAfter`,
            ...(action === 'request_changes'
              ? { changedFilePath: 'src/example.ts', line: 42, side: 'RIGHT' }
              : {}),
            elapsedAction: action,
            openedToActionMs: 192_000,
          });

          expect(response.body).toMatchObject({ ok: true });
          expect(issueRepository.updateStatus).toHaveBeenCalled();
          if (action === 'request_changes') {
            expect(
              issueRepository.requestChangesWithInlineComment,
            ).toHaveBeenCalledWith(
              prUrl,
              'src/example.ts',
              expect.stringContaining(placeholder.markdown),
              { line: 42, side: 'RIGHT' },
            );
          } else {
            expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
              prUrl,
              expect.stringContaining(placeholder.markdown),
            );
          }

          const postedBody = `Edited before\n${placeholder.markdown}\nEdited after\n${elapsedAction}`;
          if (action === 'request_changes') {
            const reviewComment = Object.assign(
              {
                path: 'src/example.ts',
                line: 42,
                side: 'RIGHT' as const,
                body: postedBody,
                createdAt: new Date(0),
              },
              { id: 2 },
            );
            issueRepository.listPullRequestReviewComments.mockResolvedValue([
              reviewComment,
            ]);
          } else {
            issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
              {
                id: 1,
                author: 'test-user',
                body: postedBody,
                createdAt: new Date(0),
              },
            ]);
            issueRepository.listPullRequestReviewComments.mockResolvedValue([
              {
                id: 1,
                path: 'src/example.ts',
                line: 42,
                side: 'RIGHT',
                body: postedBody,
                createdAt: new Date(0),
              },
            ]);
          }
          resolveUpload([
            {
              fileName: 'image.png',
              status: 'uploaded',
              markdown:
                '![image.png](https://github.com/user-attachments/image)',
            },
          ]);
          const executeWrite = jest.fn(
            async (writePath: string, body: Record<string, unknown>) =>
              writePath === '/api/comment'
                ? handleComment(nextContext, body)
                : { statusCode: 200, body: { ok: true } },
          );
          await attachmentOutbox.processDue({
            uploadAttachment,
            executeWrite,
          });

          expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(
            action === 'request_changes' ? 0 : 1,
          );
          expect(
            issueRepository.requestChangesWithInlineComment,
          ).toHaveBeenCalledTimes(action === 'request_changes' ? 1 : 0);
          if (action === 'request_changes') {
            expect(
              issueRepository.listPullRequestReviewComments,
            ).toHaveBeenCalled();
            expect(
              issueRepository.getIssueOrPullRequestComments,
            ).not.toHaveBeenCalled();
          }
          expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
            {
              org: 'o',
              repo: 'r',
              commentId: action === 'request_changes' ? 2 : 1,
            },
            `Edited before\n![image.png](https://github.com/user-attachments/image)\nEdited after\n${elapsedAction}`,
          );
        } finally {
          resolveUpload([]);
          fs.rmSync(directory, { recursive: true, force: true });
        }
      },
    );
  });

  describe('handleCreateIssue', () => {
    afterEach(() => {
      expect(
        issueRepository.listIssuesCreatedSince.mock.calls
          .map(([query]) => query)
          .filter((query) => typeof query.createdNotBeforeMs !== 'number'),
      ).toEqual([]);
    });

    it.each([
      'Owner/a/issues/1/../../../../Other/Repo',
      '../user',
      './repo',
      'owner/..',
      'owner/.',
      '../..',
      'a/b/c',
      '/b',
      'a/',
      'a b/c',
      'a/b?x',
      '',
    ])(
      'returns 400 and does not create an issue for malformed nameWithOwner %s',
      async (nameWithOwner) => {
        issueRepository.createNewIssue.mockResolvedValue(42);
        const projectRepository = {
          getProject: jest.fn().mockResolvedValue(project),
          updateStoryList: jest.fn(),
        };

        const response = await handleCreateIssue(
          contextWithCreateIssueProjectRepository(() => projectRepository),
          {
            actionId: 'malformed-name-action',
            pjcode: 'acme',
            title: 'New task title',
            storyName: '',
            nameWithOwner,
          },
        );

        expect(response.statusCode).toBe(400);
        expect(issueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(projectRepository.getProject).not.toHaveBeenCalled();
      },
    );

    const projectWithStory = (): Project => ({
      ...project,
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_blue',
            name: 'Portal redesign',
            color: 'BLUE',
            description: '',
          },
          {
            id: 'opt_green',
            name: 'Move to Okinawa',
            color: 'GREEN',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    });

    const contextWithCreateIssueProjectRepository = (
      resolveProjectRepository: ConsoleOperationContext['resolveProjectRepository'],
      baseProject: Project = projectWithStory(),
    ): ConsoleOperationContext => ({
      ...contextForProject(baseProject),
      resolveProjectRepository,
    });

    beforeEach(() => {
      issueRepository.createNewIssue.mockResolvedValue(42);
      issueRepository.addIssueToProject.mockResolvedValue('');
    });

    it('creates a pending-image issue immediately and replaces its body after an outbox restart', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-create-issue-attachment-'),
      );
      const issueUrl = 'https://github.com/o/r/issues/42';
      let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
      const uploadAttachment = jest.fn(
        () =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const createdIssue = { ...issue, url: issueUrl, body: '' };
      issueRepository.get.mockResolvedValue(createdIssue);
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(
        createdIssue,
      );
      issueRepository.listIssuesCreatedSince.mockResolvedValue([]);
      const projectRepository = {
        getProject: jest.fn().mockResolvedValue(projectWithStory()),
        updateStoryList: jest.fn(),
      };
      try {
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: issueUrl,
            fileName: 'image.png',
            content: new Uint8Array([1, 2, 3]),
          },
          uploadAttachment,
        );
        const body = {
          actionId: 'create-issue-attachment',
          pjcode: 'acme',
          title: 'New task',
          storyName: '',
          nameWithOwner: 'o/r',
          body: `before\n${stored.markdown}\nafter`,
        };
        const currentBody = `${body.body}\nsomeone edited this on GitHub`;
        issueRepository.getIssueByUrl.mockImplementation(
          async (_url, options) =>
            options?.bypassCache
              ? { ...createdIssue, body: currentBody }
              : createdIssue,
        );
        const response = await handleCreateIssue(
          {
            ...contextWithCreateIssueProjectRepository(() => projectRepository),
            attachmentOutbox: outbox,
          },
          body,
        );
        await response.backgroundTask;
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
        expect(issueRepository.createNewIssue.mock.calls[0]?.[3]).toEqual(
          expect.stringContaining(stored.markdown),
        );
        resolveUpload([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image.png](https://github.com/user-attachments/image)',
          },
        ]);
        await waitForPersistedAttachmentMarkdown(
          directory,
          '![image.png](https://github.com/user-attachments/image)',
        );
        const restarted = new ConsoleAttachmentOutbox({ directory });
        const upload = jest.fn().mockResolvedValue([
          {
            fileName: 'image.png',
            status: 'uploaded' as const,
            markdown: '![image.png](https://github.com/user-attachments/image)',
          },
        ]);
        await restarted.processDue({
          uploadAttachment: upload,
          executeWrite: async (requestPath, requestBody) => {
            expect(requestPath).toBe('/api/issuebody');
            return handleIssueBodyUpdate(
              { ...context, attachmentOutbox: restarted },
              requestBody,
            );
          },
        });
        expect(issueRepository.updateIssueBody).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateIssueBody.mock.calls[0]?.[1]).toEqual(
          expect.stringContaining(
            'before\n![image.png](https://github.com/user-attachments/image)\nafter\nsomeone edited this on GitHub',
          ),
        );
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      } finally {
        resolveUpload([]);
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('sends the finished image to /api/createissue in the initial issue body', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-create-issue-uploaded-'),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 1_000,
      });
      const markdown =
        '![image.png](https://github.com/user-attachments/image)';
      const projectRepository = {
        getProject: jest.fn().mockResolvedValue(projectWithStory()),
        updateStoryList: jest.fn(),
      };
      try {
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: 'https://github.com/o/r/issues/42',
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          jest
            .fn()
            .mockResolvedValue([
              { fileName: 'image.png', status: 'uploaded' as const, markdown },
            ]),
        );
        const response = await handleCreateIssue(
          {
            ...contextWithCreateIssueProjectRepository(() => projectRepository),
            attachmentOutbox: outbox,
          },
          {
            actionId: 'create-issue-uploaded',
            pjcode: 'acme',
            title: 'New task',
            storyName: '',
            nameWithOwner: 'o/r',
            body: stored.markdown,
          },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.createNewIssue.mock.calls[0]?.[3]).toContain(
          markdown,
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('keeps issue creation successful when deferred body registration fails', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-create-issue-attachment-registration-'),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const errorLog = jest.spyOn(console, 'error').mockImplementation();
      issueRepository.get.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/42',
      });
      issueRepository.listIssuesCreatedSince.mockResolvedValue([]);
      jest
        .spyOn(outbox, 'deferWrite')
        .mockRejectedValue(new Error('disk full'));
      try {
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: 'https://github.com/o/r/issues/42',
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          jest.fn(
            () => new Promise<IssueAttachmentUploadResult[]>(() => undefined),
          ),
        );
        const response = await handleCreateIssue(
          {
            ...contextWithCreateIssueProjectRepository(() => ({
              getProject: jest.fn().mockResolvedValue(projectWithStory()),
              updateStoryList: jest.fn(),
            })),
            attachmentOutbox: outbox,
          },
          {
            actionId: 'create-issue-registration-failure',
            pjcode: 'acme',
            title: 'New task',
            storyName: '',
            nameWithOwner: 'o/r',
            body: stored.markdown,
          },
        );
        await response.backgroundTask;
        expect(response.statusCode).toBe(200);
        expect(errorLog).toHaveBeenCalledWith(
          '[console-operation-api] failed to register a deferred attachment update:',
          expect.anything(),
          expect.any(Error),
        );
      } finally {
        errorLog.mockRestore();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('uses the fresh story option id from GitHub when the cached option id is stale', async () => {
      const cachedProject = projectWithStory();
      const freshProject: Project = {
        ...cachedProject,
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          workflowManagementStory: { id: 'wms', name: 'workflow' },
          stories: [
            {
              id: 'fresh_id',
              name: 'Portal redesign',
              color: 'BLUE',
              description: '',
            },
          ],
        },
      };
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/42',
        itemId: 'PVTI_new',
      };
      issueRepository.get.mockResolvedValue(createdIssue);

      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(freshProject),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-1',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );

      expect(response.statusCode).toBe(200);
      await response.backgroundTask;
      expect(issueRepository.updateStory).toHaveBeenCalledWith(
        expect.anything(),
        createdIssue,
        'fresh_id',
      );
    });

    it('returns main rate-limit failure response and stores a queued task creation', async () => {
      const rateLimitError = new GitHubRateLimitError(
        'HTTP 403 GitHub API rate limit exceeded',
        '2026-09-05T15:20:00.000Z',
      );
      const queuedItems: RateLimitQueuedWrite[] = [];
      const queue: RateLimitWriteQueue = {
        append: (item) => queuedItems.push(item),
        list: () => queuedItems,
        update: () => undefined,
        remove: () => undefined,
        deadLetter: () => undefined,
      };
      issueRepository.listIssuesCreatedSince.mockResolvedValue([]);
      issueRepository.createNewIssue.mockRejectedValue(rateLimitError);
      const queuedRepository = wrapWithRateLimitWriteQueue({
        target: issueRepository,
        methodNames: ['createNewIssue'],
        tokenKey: 'owner-token',
        queue,
        now: () => new Date('2026-09-05T15:19:00.000Z'),
        log: () => undefined,
      });

      const response = await handleCreateIssue(
        {
          ...contextWithCreateIssueProjectRepository(() => ({
            getProject: jest.fn().mockResolvedValue(projectWithStory()),
            updateStoryList: jest.fn(),
          })),
          resolveIssueRepository: () => queuedRepository,
        },
        {
          actionId: 'queued-create-action',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );

      expect(response).toEqual({
        statusCode: 200,
        body: {
          ok: false,
          error: rateLimitError.message,
          rateLimitResetAt: rateLimitError.rateLimitResetAt,
        },
      });
      expect(queue.list()).toEqual([
        expect.objectContaining({ method: 'createNewIssue' }),
      ]);
    });

    it('creates the issue once and returns the first result when the same actionId is posted again', async () => {
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/42',
        itemId: 'PVTI_new',
      };
      issueRepository.get.mockResolvedValue(createdIssue);
      const operationContext = contextWithCreateIssueProjectRepository(() => ({
        getProject: jest.fn().mockResolvedValue(projectWithStory()),
        updateStoryList: jest.fn(),
      }));
      const body = {
        pjcode: 'acme',
        title: 'New task title',
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
        actionId: 'create-issue-once-1',
      };

      const first = await handleCreateIssue(operationContext, body);
      await first.backgroundTask;
      const second = await handleCreateIssue(operationContext, body);
      await second.backgroundTask;

      expect({
        createCalls: issueRepository.createNewIssue.mock.calls.length,
        firstStatus: first.statusCode,
        secondStatus: second.statusCode,
        secondBody: second.body,
      }).toEqual({
        createCalls: 1,
        firstStatus: 200,
        secondStatus: 200,
        secondBody: first.body,
      });
      expect(issueRepository.createNewIssue.mock.calls[0][3]).toMatch(
        /<!-- tdpm-create-action-id: create-issue-once-1 -->$/,
      );
    });

    it('answers a resend of an actionId whose issue the server already created with that issue and creates no second issue', async () => {
      const existingIssueUrl = 'https://github.com/acme-labs/portal/issues/42';
      const actionId = 'create-issue-already-created-1';
      issueRepository.listIssuesCreatedSince.mockResolvedValue([
        {
          url: existingIssueUrl,
          title: 'New task title',
          number: '42',
          body: `Task body\n\n<!-- tdpm-create-action-id: ${actionId} -->`,
        },
      ]);
      issueRepository.get.mockResolvedValue({
        ...mock<Issue>(),
        url: existingIssueUrl,
        itemId: 'PVTI_existing',
      });

      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
          actionId,
        },
      );
      await response.backgroundTask;

      expect({
        statusCode: response.statusCode,
        isSuccess: !(isRecord(response.body) && response.body.ok === false),
        carriesExistingIssue:
          isRecord(response.body) &&
          response.body.issueUrl === existingIssueUrl,
        createCalls: issueRepository.createNewIssue.mock.calls.length,
      }).toEqual({
        statusCode: 200,
        isSuccess: true,
        carriesExistingIssue: true,
        createCalls: 0,
      });
    });

    it('uses the fresh story fieldId when the cached fieldId is stale', async () => {
      const cachedProject: Project = {
        ...projectWithStory(),
        story: {
          name: 'Story',
          fieldId: 'PVTSSF_stale',
          databaseId: 1,
          workflowManagementStory: { id: 'wms', name: 'workflow' },
          stories: [
            {
              id: 'opt_blue',
              name: 'Portal redesign',
              color: 'BLUE',
              description: '',
            },
          ],
        },
      };
      const freshProject: Project = {
        ...cachedProject,
        story: {
          name: 'Story',
          fieldId: 'PVTSSF_fresh',
          databaseId: 1,
          workflowManagementStory: { id: 'wms', name: 'workflow' },
          stories: [
            {
              id: 'opt_blue',
              name: 'Portal redesign',
              color: 'BLUE',
              description: '',
            },
          ],
        },
      };
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/42',
        itemId: 'PVTI_new',
      };
      issueRepository.get.mockResolvedValue(createdIssue);

      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(
          () => ({
            getProject: jest.fn().mockResolvedValue(freshProject),
            updateStoryList: jest.fn(),
          }),
          cachedProject,
        ),
        {
          actionId: 'action-2',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      await response.backgroundTask;

      const expectedFreshStory = {
        name: 'Story',
        fieldId: 'PVTSSF_fresh',
        databaseId: 1,
        workflowManagementStory: { id: 'wms', name: 'workflow' },
        stories: [
          {
            id: 'opt_blue',
            name: 'Portal redesign',
            color: 'BLUE' as const,
            description: '',
          },
        ],
      };
      expect(issueRepository.updateStory).toHaveBeenCalledWith(
        expect.objectContaining({ story: expectedFreshStory }),
        createdIssue,
        'opt_blue',
      );
    });

    it('creates the issue, adds it to the project, and sets the story', async () => {
      const storyProject = projectWithStory();
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/42',
        itemId: 'PVTI_new',
      };
      issueRepository.get.mockResolvedValue(createdIssue);

      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(storyProject),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-3',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        ok: true,
        issueUrl: 'https://github.com/acme-labs/portal/issues/42',
      });
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'acme-labs',
        'portal',
        'New task title',
        '<!-- tdpm-create-action-id: action-3 -->',
        ['authenticated-user'],
        [],
      );
      await response.backgroundTask;
      expect(issueRepository.addIssueToProject).toHaveBeenCalledWith(
        storyProject,
        'https://github.com/acme-labs/portal/issues/42',
      );
      expect(issueRepository.updateStory).toHaveBeenCalledWith(
        expect.objectContaining({ story: storyProject.story }),
        createdIssue,
        'opt_blue',
      );
    });

    it('resolves the issue repository from a proxy url of the target repo', async () => {
      const resolvedUrls: string[] = [];
      const recordingContext: ConsoleOperationContext = {
        ...contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        resolveIssueRepository: (url: string) => {
          resolvedUrls.push(url);
          return issueRepository;
        },
      };
      issueRepository.get.mockResolvedValue(null);

      const response = await handleCreateIssue(recordingContext, {
        actionId: 'action-4',
        pjcode: 'acme',
        title: 'Task',
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
      });
      await response.backgroundTask;

      expect(resolvedUrls).toContain(
        'https://github.com/acme-labs/portal/issues/0',
      );
    });

    it('fails the step when the issue re-read is empty after addIssueToProject, without updating the story', async () => {
      issueRepository.get.mockResolvedValue(null);

      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-5',
          pjcode: 'acme',
          title: 'Task without project item',
          storyName: 'Move to Okinawa',
          nameWithOwner: 'acme-labs/portal',
        },
      );

      await response.backgroundTask;
      expect(response.statusCode).toBe(500);
      expect(response.body).not.toHaveProperty('ok', true);
      expect(response.body).toMatchObject({ failedStep: 'addIssueToProject' });
      expect(issueRepository.updateStory).not.toHaveBeenCalled();
    });

    it('does not report success when the resumed issue re-read is empty', async () => {
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/42',
        itemId: 'PVTI_new',
      };
      issueRepository.get.mockResolvedValueOnce(createdIssue);
      issueRepository.updateStory.mockRejectedValueOnce(
        new Error('updateStory failed'),
      );
      const operationContext = contextWithCreateIssueProjectRepository(() => ({
        getProject: jest.fn().mockResolvedValue(projectWithStory()),
        updateStoryList: jest.fn(),
      }));
      const body = {
        pjcode: 'acme',
        title: 'New task title',
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
        actionId: 'create-issue-resume-empty-reread-1',
      };

      const first = await handleCreateIssue(operationContext, body);
      await first.backgroundTask;
      expect(first.statusCode).toBe(500);
      expect(first.body).toMatchObject({ failedStep: 'updateStory' });

      issueRepository.get.mockResolvedValue(null);
      const second = await handleCreateIssue(operationContext, body);
      await second.backgroundTask;

      expect(second.statusCode).toBe(500);
      expect(second.body).not.toHaveProperty('ok', true);
      expect(second.body).toMatchObject({ failedStep: 'addIssueToProject' });
      expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
    });

    describe('add step verifies live project state before reporting failure', () => {
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/42',
        itemId: 'PVTI_new',
      };

      const verifyingContext = () => {
        const base = contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        }));
        return { ...base, addIssueToProjectVerifyDelaysMs: [0, 0, 0] };
      };

      const createBody = (actionId: string) => ({
        pjcode: 'acme',
        title: 'Task verified after add',
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
        actionId,
      });

      it('reports success when the add mutation rejects but the item is live in the project, for duplicate and non-duplicate errors', async () => {
        const cases = [
          { addError: 'Content already exists in this project' },
          { addError: 'boom: GraphQL unavailable' },
        ];
        issueRepository.get.mockResolvedValue(createdIssue);

        const outcomes: Array<{
          addError: string;
          statusCode: number;
          body: unknown;
          storyUpdateCalls: number;
          addCalls: number;
        }> = [];
        for (const [index, testCase] of cases.entries()) {
          issueRepository.addIssueToProject.mockClear();
          issueRepository.updateStory.mockClear();
          issueRepository.addIssueToProject.mockRejectedValueOnce(
            new Error(testCase.addError),
          );
          const response = await handleCreateIssue(
            verifyingContext(),
            createBody(`action-verify-add-rejected-${index}`),
          );
          await response.backgroundTask;
          outcomes.push({
            addError: testCase.addError,
            statusCode: response.statusCode,
            body: response.body,
            storyUpdateCalls: issueRepository.updateStory.mock.calls.length,
            addCalls: issueRepository.addIssueToProject.mock.calls.length,
          });
        }

        expect(
          outcomes.map(
            ({ addError, statusCode, storyUpdateCalls, addCalls }) => ({
              addError,
              statusCode,
              storyUpdateCalls,
              addCalls,
            }),
          ),
        ).toEqual(
          cases.map((testCase) => ({
            addError: testCase.addError,
            statusCode: 200,
            storyUpdateCalls: 1,
            addCalls: 1,
          })),
        );
        for (const outcome of outcomes) {
          expect(outcome.body).toEqual(expect.objectContaining({ ok: true }));
          expect(outcome.body).not.toHaveProperty('failedStep');
        }
      });

      it('reports success when the first read-back after a successful add returns null and a later read finds the item', async () => {
        issueRepository.get
          .mockResolvedValueOnce(null)
          .mockResolvedValue(createdIssue);

        const response = await handleCreateIssue(
          verifyingContext(),
          createBody('action-verify-null-then-found-1'),
        );
        await response.backgroundTask;

        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual(expect.objectContaining({ ok: true }));
        expect(response.body).not.toHaveProperty('failedStep');
        expect(issueRepository.get.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateStory).toHaveBeenCalledTimes(1);
      });

      it('reports success when the first read-back after a successful add throws and a later read finds the item', async () => {
        issueRepository.get
          .mockRejectedValueOnce(new Error('transient read failure'))
          .mockResolvedValue(createdIssue);

        const response = await handleCreateIssue(
          verifyingContext(),
          createBody('action-verify-throw-then-found-1'),
        );
        await response.backgroundTask;

        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual(expect.objectContaining({ ok: true }));
        expect(response.body).not.toHaveProperty('failedStep');
        expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
      });

      it('fails the add step with the real add error visible when the add mutation rejects and the item is never found, without updating the story', async () => {
        issueRepository.addIssueToProject.mockRejectedValueOnce(
          new Error('boom: GraphQL unavailable'),
        );
        issueRepository.get.mockResolvedValue(null);

        const response = await handleCreateIssue(
          verifyingContext(),
          createBody('action-verify-add-rejected-missing-1'),
        );
        await response.backgroundTask;

        expect(response.statusCode).toBe(500);
        expect(response.body).toMatchObject({
          ok: false,
          issueCreated: true,
          failedStep: 'addIssueToProject',
        });
        expect(JSON.stringify(response.body)).toContain(
          'boom: GraphQL unavailable',
        );
        expect(issueRepository.get.mock.calls.length).toBeGreaterThan(1);
        expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateStory).not.toHaveBeenCalled();
      });

      it('retries the read-back and fails the add step when every read returns null after a successful add, without updating the story', async () => {
        issueRepository.get.mockResolvedValue(null);

        const response = await handleCreateIssue(
          verifyingContext(),
          createBody('action-verify-null-always-1'),
        );
        await response.backgroundTask;

        expect(response.statusCode).toBe(500);
        expect(response.body).not.toHaveProperty('ok', true);
        expect(response.body).toMatchObject({
          failedStep: 'addIssueToProject',
        });
        expect(issueRepository.get.mock.calls.length).toBeGreaterThan(1);
        expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateStory).not.toHaveBeenCalled();
      });

      it('returns success with the issue URL and calls the add mutation exactly once on the plain success path', async () => {
        issueRepository.get.mockResolvedValue(createdIssue);

        const response = await handleCreateIssue(
          verifyingContext(),
          createBody('action-verify-plain-success-1'),
        );
        await response.backgroundTask;

        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual(
          expect.objectContaining({
            ok: true,
            issueUrl: 'https://github.com/acme-labs/portal/issues/42',
          }),
        );
        expect(response.body).not.toHaveProperty('failedStep');
        expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
      });

      it('does not report success when the resumed flow re-read stays empty after the add step was completed', async () => {
        issueRepository.get.mockResolvedValue(createdIssue);
        issueRepository.updateStory.mockRejectedValueOnce(
          new Error('updateStory failed'),
        );
        const operationContext = verifyingContext();
        const body = createBody('action-verify-resume-empty-1');

        const first = await handleCreateIssue(operationContext, body);
        await first.backgroundTask;
        expect(first.statusCode).toBe(500);
        expect(first.body).toMatchObject({ failedStep: 'updateStory' });

        issueRepository.get.mockResolvedValue(null);
        const second = await handleCreateIssue(operationContext, body);
        await second.backgroundTask;

        expect(second.statusCode).toBe(500);
        expect(second.body).not.toHaveProperty('ok', true);
        expect(second.body).toMatchObject({ failedStep: 'addIssueToProject' });
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
        expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
      });

      it('completes the updateStory step only when the live story matches the configured story, and otherwise reports the original error', async () => {
        const cases: Array<{
          name: string;
          liveRead: { story: string | null } | 'throws';
          expectedStatusCode: number;
        }> = [
          {
            name: 'live story equals the configured story',
            liveRead: { story: 'Portal redesign' },
            expectedStatusCode: 200,
          },
          {
            name: 'live story is null',
            liveRead: { story: null },
            expectedStatusCode: 500,
          },
          {
            name: 'live story is another story',
            liveRead: { story: 'Move to Okinawa' },
            expectedStatusCode: 500,
          },
          {
            name: 'live read throws on every completion check',
            liveRead: 'throws',
            expectedStatusCode: 500,
          },
        ];
        for (const [index, testCase] of cases.entries()) {
          issueRepository.get.mockReset();
          issueRepository.updateStory.mockReset();
          issueRepository.updateStory.mockRejectedValueOnce(
            new Error('story update failed'),
          );
          if (testCase.liveRead === 'throws') {
            issueRepository.get
              .mockResolvedValueOnce(createdIssue)
              .mockRejectedValue(new Error('read failed during story check'));
          } else {
            issueRepository.get
              .mockResolvedValueOnce(createdIssue)
              .mockResolvedValue({
                ...mock<Issue>(),
                url: createdIssue.url,
                itemId: 'PVTI_new',
                story: testCase.liveRead.story,
              });
          }

          const response = await handleCreateIssue(
            verifyingContext(),
            createBody(`action-verify-story-live-${index}`),
          );
          await response.backgroundTask;

          expect({
            name: testCase.name,
            statusCode: response.statusCode,
            updateStoryCalls: issueRepository.updateStory.mock.calls.length,
          }).toEqual({
            name: testCase.name,
            statusCode: testCase.expectedStatusCode,
            updateStoryCalls: 1,
          });
          if (testCase.expectedStatusCode === 200) {
            expect(response.body).toEqual(
              expect.objectContaining({ ok: true }),
            );
            expect(response.body).not.toHaveProperty('failedStep');
          } else {
            expect(response.body).toMatchObject({
              ok: false,
              failedStep: 'updateStory',
              error: 'story update failed',
            });
          }
        }
      });

      it('completes the setIssueAgentField step only when the live agent option matches the configured one, and otherwise reports the original error', async () => {
        const agentField = {
          name: 'Agent',
          fieldId: 'agentField',
          options: [
            {
              id: 'agent_opt_developer',
              name: 'developer',
              color: 'BLUE' as const,
              description: '',
            },
          ],
        };
        const projectWithStoryAndAgent = (): Project => ({
          ...projectWithStory(),
          agent: agentField,
        });
        const agentVerifyingContext = () => {
          const base = contextWithCreateIssueProjectRepository(
            () => ({
              getProject: jest
                .fn()
                .mockResolvedValue(projectWithStoryAndAgent()),
              updateStoryList: jest.fn(),
            }),
            projectWithStoryAndAgent(),
          );
          return { ...base, addIssueToProjectVerifyDelaysMs: [0, 0, 0] };
        };
        const cases = [
          {
            liveAgentOptionId: 'agent_opt_developer',
            expectedStatusCode: 200,
          },
          {
            liveAgentOptionId: 'agent_opt_other',
            expectedStatusCode: 500,
          },
        ];
        for (const [index, testCase] of cases.entries()) {
          issueRepository.get.mockReset();
          issueRepository.setIssueAgentField.mockReset();
          issueRepository.setIssueAgentField.mockRejectedValueOnce(
            new Error('agent update failed'),
          );
          issueRepository.get
            .mockResolvedValueOnce(createdIssue)
            .mockResolvedValue({
              ...mock<Issue>(),
              url: createdIssue.url,
              itemId: 'PVTI_new',
              story: 'Portal redesign',
              agentOptionId: testCase.liveAgentOptionId,
            });

          const response = await handleCreateIssue(agentVerifyingContext(), {
            ...createBody(`action-verify-agent-live-${index}`),
            agentOptionId: 'agent_opt_developer',
          });
          await response.backgroundTask;

          expect({
            liveAgentOptionId: testCase.liveAgentOptionId,
            statusCode: response.statusCode,
            setIssueAgentFieldCalls:
              issueRepository.setIssueAgentField.mock.calls.length,
          }).toEqual({
            liveAgentOptionId: testCase.liveAgentOptionId,
            statusCode: testCase.expectedStatusCode,
            setIssueAgentFieldCalls: 1,
          });
          if (testCase.expectedStatusCode === 200) {
            expect(response.body).toEqual(
              expect.objectContaining({ ok: true }),
            );
            expect(response.body).not.toHaveProperty('failedStep');
          } else {
            expect(response.body).toMatchObject({
              ok: false,
              failedStep: 'setIssueAgentField',
              error: 'agent update failed',
            });
          }
        }
      });

      it('reports success when the project fields read fails once after the item is verified on the board', async () => {
        const getProject = jest
          .fn()
          .mockRejectedValueOnce(
            new Error('project fields temporarily unavailable'),
          )
          .mockResolvedValue(projectWithStory());
        issueRepository.get.mockResolvedValue(createdIssue);

        const response = await handleCreateIssue(
          {
            ...contextWithCreateIssueProjectRepository(() => ({
              getProject,
              updateStoryList: jest.fn(),
            })),
            addIssueToProjectVerifyDelaysMs: [0, 0, 0],
          },
          createBody('action-verify-project-fields-read-retry'),
        );
        await response.backgroundTask;

        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual(expect.objectContaining({ ok: true }));
        expect(response.body).not.toHaveProperty('failedStep');
        expect(issueRepository.updateStory).toHaveBeenCalledTimes(1);
      });

      it('reports a failed loadProjectFields step, not addIssueToProject, when the project fields read keeps failing', async () => {
        const getProject = jest
          .fn()
          .mockRejectedValue(new Error('project fields unavailable'));
        issueRepository.get.mockResolvedValue(createdIssue);

        const response = await handleCreateIssue(
          {
            ...contextWithCreateIssueProjectRepository(() => ({
              getProject,
              updateStoryList: jest.fn(),
            })),
            addIssueToProjectVerifyDelaysMs: [0, 0, 0],
          },
          createBody('action-verify-project-fields-read-exhausted'),
        );
        await response.backgroundTask;

        expect(response.statusCode).toBe(500);
        expect(response.body).toMatchObject({
          ok: false,
          issueCreated: true,
          failedStep: 'loadProjectFields',
        });
        expect(response.body).toHaveProperty(
          'error',
          expect.stringContaining('project fields unavailable'),
        );
        expect(response.body).not.toHaveProperty(
          'failedStep',
          'addIssueToProject',
        );
        expect(getProject).toHaveBeenCalledTimes(4);
        expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateStory).not.toHaveBeenCalled();
      });
    });

    it('does not create when the creation intent cannot be written durably', async () => {
      const writeSpy = jest
        .spyOn(consoleActionResultStore, 'writeConsoleActionRecord')
        .mockImplementation(() => {
          throw new Error('EIO: intent store write failed');
        });
      try {
        const response = await handleCreateIssue(
          contextWithCreateIssueProjectRepository(() => ({
            getProject: jest.fn().mockResolvedValue(projectWithStory()),
            updateStoryList: jest.fn(),
          })),
          {
            pjcode: 'acme',
            title: 'New task title',
            storyName: 'Portal redesign',
            nameWithOwner: 'acme-labs/portal',
            actionId: 'create-issue-intent-write-fails-1',
          },
        );

        expect(response.statusCode).toBe(500);
        expect(issueRepository.createNewIssue).not.toHaveBeenCalled();
      } finally {
        writeSpy.mockRestore();
      }
    });

    it('does not report success when the fresh issue re-read is empty', async () => {
      issueRepository.get.mockResolvedValue(null);
      const operationContext = contextWithCreateIssueProjectRepository(() => ({
        getProject: jest.fn().mockResolvedValue(projectWithStory()),
        updateStoryList: jest.fn(),
      }));

      const response = await handleCreateIssue(operationContext, {
        pjcode: 'acme',
        title: 'New task title',
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
        actionId: 'create-issue-fresh-empty-reread-1',
      });

      expect(response.statusCode).toBe(500);
      expect(response.body).toMatchObject({
        failedStep: 'addIssueToProject',
      });
      expect(response.body).not.toMatchObject({ ok: true });
      expect(issueRepository.updateStory).not.toHaveBeenCalled();
    });

    it('keeps the creation intent durable across a restart in the console data directory', async () => {
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
      const dataDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-restart-'),
      );
      try {
        const createdIssue: Issue = {
          ...mock<Issue>(),
          url: 'https://github.com/acme-labs/portal/issues/42',
          itemId: 'PVTI_new',
        };
        const actionId = 'create-issue-restart-durable-1';
        const marker = `<!-- tdpm-create-action-id: ${actionId} -->`;
        issueRepository.createNewIssue.mockRejectedValueOnce(
          new Error('socket hang up'),
        );
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
          {
            url: 'https://github.com/acme-labs/portal/issues/42',
            title: 'New task title',
            number: '42',
            body: marker,
          },
        ]);
        issueRepository.get
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null);
        issueRepository.get.mockResolvedValue(createdIssue);
        issueRepository.addIssueToProject.mockRejectedValueOnce(
          new Error('addIssueToProject failed'),
        );
        const restartContext = {
          ...contextWithCreateIssueProjectRepository(() => ({
            getProject: jest.fn().mockResolvedValue(projectWithStory()),
            updateStoryList: jest.fn(),
          })),
          consoleDataOutputDir: dataDir,
          addIssueToProjectVerifyDelaysMs: [0, 0, 0],
        };
        const body = {
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
          actionId,
        };

        const first = await handleCreateIssue(restartContext, body);
        await first.backgroundTask;
        expect(first.statusCode).toBe(500);

        let handleAfterRestart: typeof handleCreateIssue = handleCreateIssue;
        await jest.isolateModulesAsync(async () => {
          const restartedModule = await import('./consoleOperationApi');
          handleAfterRestart = restartedModule.handleCreateIssue;
        });
        const second = await handleAfterRestart(restartContext, body);
        await second.backgroundTask;

        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });

    it('rejects when title is missing', async () => {
      const response = await handleCreateIssue(context, {
        pjcode: 'acme',
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
      });
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'title is required' },
      });
    });

    it.each([
      {
        caseName: 'storyName is absent with a Story field',
        storyName: undefined,
        projectToUse: projectWithStory(),
      },
      {
        caseName: 'storyName is empty with a Story field',
        storyName: '',
        projectToUse: projectWithStory(),
      },
      {
        caseName: 'storyName is absent without a Story field',
        storyName: undefined,
        projectToUse: { ...projectWithStory(), story: null },
      },
      {
        caseName: 'storyName is empty without a Story field',
        storyName: '',
        projectToUse: { ...projectWithStory(), story: null },
      },
    ])(
      'creates and adds an issue when $caseName',
      async ({ storyName, projectToUse }) => {
        const createdIssue: Issue = {
          ...mock<Issue>(),
          url: 'https://github.com/acme-labs/portal/issues/42',
          itemId: 'PVTI_new',
        };
        issueRepository.get.mockResolvedValue(createdIssue);
        const response = await handleCreateIssue(
          contextWithCreateIssueProjectRepository(
            () => ({
              getProject: jest.fn().mockResolvedValue(projectToUse),
              updateStoryList: jest.fn(),
            }),
            projectToUse,
          ),
          {
            pjcode: 'acme',
            title: 'Task without a story',
            ...(storyName === undefined ? {} : { storyName }),
            nameWithOwner: 'acme-labs/portal',
            actionId: 'create-task-without-story',
          },
        );

        expect(response.statusCode).toBe(200);
        await response.backgroundTask;
        expect(issueRepository.addIssueToProject).toHaveBeenCalledWith(
          projectToUse,
          createdIssue.url,
        );
        expect(issueRepository.updateStory).not.toHaveBeenCalled();
      },
    );

    it.each([
      { caseName: 'numeric', storyName: 123 },
      { caseName: 'array', storyName: ['x'] },
      { caseName: 'boolean', storyName: true },
    ])(
      'rejects a non-string storyName with the existing error ($caseName)',
      async ({ storyName }) => {
        const response = await handleCreateIssue(
          contextWithCreateIssueProjectRepository(() => ({
            getProject: jest.fn().mockResolvedValue(projectWithStory()),
            updateStoryList: jest.fn(),
          })),
          {
            pjcode: 'acme',
            title: 'Task without a story',
            storyName,
            nameWithOwner: 'acme-labs/portal',
            actionId: `reject-non-string-story-name-${typeof storyName}`,
          },
        );

        expect(response).toEqual({
          statusCode: 400,
          body: { error: 'storyName is required' },
        });
        expect(issueRepository.addIssueToProject).not.toHaveBeenCalled();
        expect(issueRepository.createNewIssue).not.toHaveBeenCalled();
      },
    );

    it('rejects when nameWithOwner is missing', async () => {
      const response = await handleCreateIssue(context, {
        pjcode: 'acme',
        title: 'Task',
        storyName: 'Portal redesign',
      });
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'nameWithOwner is required' },
      });
    });

    it('rejects when nameWithOwner has no slash', async () => {
      const response = await handleCreateIssue(context, {
        pjcode: 'acme',
        title: 'Task',
        storyName: 'Portal redesign',
        nameWithOwner: 'noslash',
      });
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'nameWithOwner must be in owner/repo format' },
      });
    });

    it('rejects when pjcode is not configured', async () => {
      const response = await handleCreateIssue(context, {
        actionId: 'action-6',
        pjcode: 'unknown',
        title: 'Task',
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
      });
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'no project configured for pjcode "unknown"' },
      });
    });

    it('rejects when the project has no story field', async () => {
      const projectWithoutStory: Project = { ...project, story: null };

      const response = await handleCreateIssue(
        contextForProject(projectWithoutStory),
        {
          actionId: 'action-7',
          pjcode: 'acme',
          title: 'Task',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'project does not have a story field' },
      });
    });

    it('returns 200 with issue URL after addIssueToProject completes', async () => {
      issueRepository.addIssueToProject.mockResolvedValue('');

      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-8',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        ok: true,
        issueUrl: 'https://github.com/acme-labs/portal/issues/42',
      });
      expect(issueRepository.createNewIssue).toHaveBeenCalled();
      expect(issueRepository.addIssueToProject).toHaveBeenCalled();
    });

    it('creates issue and runs background setup using cached data when resolveProjectRepository is null', async () => {
      const storyProject = projectWithStory();
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/42',
        itemId: 'PVTI_new',
      };
      issueRepository.get.mockResolvedValue(createdIssue);

      const response = await handleCreateIssue(
        contextForProject(storyProject),
        {
          actionId: 'action-9',
          pjcode: 'acme',
          title: 'Task',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );

      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        ok: true,
        issueUrl: 'https://github.com/acme-labs/portal/issues/42',
      });
      await response.backgroundTask;
      expect(issueRepository.updateStory).toHaveBeenCalledWith(
        expect.objectContaining({ story: storyProject.story }),
        createdIssue,
        'opt_blue',
      );
    });

    it('rejects when the storyName is not found in the project', async () => {
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-10',
          pjcode: 'acme',
          title: 'Task',
          storyName: 'Nonexistent story',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: {
          error: 'story option "Nonexistent story" not found in project',
        },
      });
    });

    it('succeeds when storyName is absent from cached project but present in fresh GitHub data', async () => {
      const cachedProjectWithoutStory: Project = {
        ...projectWithStory(),
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          workflowManagementStory: { id: 'wms', name: 'workflow' },
          stories: [
            {
              id: 'opt_green',
              name: 'Move to Okinawa',
              color: 'GREEN',
              description: '',
            },
          ],
        },
      };
      const freshProjectWithStory: Project = {
        ...projectWithStory(),
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          workflowManagementStory: { id: 'wms', name: 'workflow' },
          stories: [
            {
              id: 'opt_blue',
              name: 'Portal redesign',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_green',
              name: 'Move to Okinawa',
              color: 'GREEN',
              description: '',
            },
          ],
        },
      };
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/42',
        itemId: 'PVTI_new',
      };
      issueRepository.get.mockResolvedValue(createdIssue);

      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(
          () => ({
            getProject: jest.fn().mockResolvedValue(freshProjectWithStory),
            updateStoryList: jest.fn(),
          }),
          cachedProjectWithoutStory,
        ),
        {
          actionId: 'action-11',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );

      expect(response.statusCode).toBe(200);
      await response.backgroundTask;
      expect(issueRepository.updateStory).toHaveBeenCalledWith(
        expect.anything(),
        createdIssue,
        'opt_blue',
      );
    });

    it('creates issue with provided body text when body is given', async () => {
      issueRepository.get.mockResolvedValue(null);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-12',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
          body: 'Task body content here',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'acme-labs',
        'portal',
        'New task title',
        'Task body content here\n<!-- tdpm-create-action-id: action-12 -->',
        ['authenticated-user'],
        [],
      );
    });

    it('combines body and referenceUrl when both are provided', async () => {
      issueRepository.get.mockResolvedValue(null);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-13',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
          body: 'Task body content here',
          referenceUrl: 'https://github.com/owner/repo/issues/99',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'acme-labs',
        'portal',
        'New task title',
        'Task body content here\n\nRelated: https://github.com/owner/repo/issues/99\n<!-- tdpm-create-action-id: action-13 -->',
        ['authenticated-user'],
        [],
      );
    });

    it('treats whitespace-only body as absent and uses empty body', async () => {
      issueRepository.get.mockResolvedValue(null);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-14',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
          body: '   ',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'acme-labs',
        'portal',
        'New task title',
        '<!-- tdpm-create-action-id: action-14 -->',
        ['authenticated-user'],
        [],
      );
    });

    it('creates issue with body containing referenceUrl when referenceUrl is provided', async () => {
      issueRepository.get.mockResolvedValue(null);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-15',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
          referenceUrl: 'https://github.com/owner/repo/issues/99',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'acme-labs',
        'portal',
        'New task title',
        'Related: https://github.com/owner/repo/issues/99\n<!-- tdpm-create-action-id: action-15 -->',
        ['authenticated-user'],
        [],
      );
    });

    it('creates issue with empty body when referenceUrl is not provided', async () => {
      issueRepository.get.mockResolvedValue(null);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-16',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'acme-labs',
        'portal',
        'New task title',
        '<!-- tdpm-create-action-id: action-16 -->',
        ['authenticated-user'],
        [],
      );
    });

    it('sets agent field when agentOptionId is provided and project has agent field', async () => {
      const agentField = {
        name: 'Agent',
        fieldId: 'agentField',
        options: [
          {
            id: 'agent_opt_developer',
            name: 'developer',
            color: 'BLUE' as const,
            description: '',
          },
        ],
      };
      const projectWithStoryAndAgent = (): Project => ({
        ...projectWithStory(),
        agent: agentField,
      });
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/42',
        itemId: 'PVTI_new',
      };
      issueRepository.get.mockResolvedValue(createdIssue);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(
          () => ({
            getProject: jest.fn().mockResolvedValue(projectWithStoryAndAgent()),
            updateStoryList: jest.fn(),
          }),
          projectWithStoryAndAgent(),
        ),
        {
          actionId: 'action-17',
          pjcode: 'acme',
          title: 'Task with agent',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
          agentOptionId: 'agent_opt_developer',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.setIssueAgentField).toHaveBeenCalledWith(
        'https://github.com/acme-labs/portal/issues/42',
        expect.objectContaining({ agent: agentField }),
        'agent_opt_developer',
      );
    });

    it('skips setting agent when agentOptionId is not provided', async () => {
      issueRepository.get.mockResolvedValue(null);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          pjcode: 'acme',
          title: 'Task without agent',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });

    it('skips setting agent when project has no agent field', async () => {
      const projectWithStoryNoAgent = (): Project => ({
        ...projectWithStory(),
        agent: null,
      });
      issueRepository.get.mockResolvedValue(null);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(
          () => ({
            getProject: jest.fn().mockResolvedValue(projectWithStoryNoAgent()),
            updateStoryList: jest.fn(),
          }),
          projectWithStoryNoAgent(),
        ),
        {
          pjcode: 'acme',
          title: 'Task',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
          agentOptionId: 'agent_opt_developer',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.setIssueAgentField).not.toHaveBeenCalled();
    });

    it('assigns the authenticated user as assignee when creating an issue', async () => {
      issueRepository.get.mockResolvedValue(null);
      issueRepository.getAuthenticatedUserLogin.mockResolvedValue(
        'authenticated-user',
      );

      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-18',
          pjcode: 'acme',
          title: 'New task title',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      await response.backgroundTask;

      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'acme-labs',
        'portal',
        'New task title',
        '<!-- tdpm-create-action-id: action-18 -->',
        ['authenticated-user'],
        [],
      );
    });

    it('truncates title to 256 characters and prepends full title to body when title exceeds limit', async () => {
      issueRepository.get.mockResolvedValue(null);
      const longTitle = 'A'.repeat(257);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-19',
          pjcode: 'acme',
          title: longTitle,
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'acme-labs',
        'portal',
        'A'.repeat(256),
        `${longTitle}\n<!-- tdpm-create-action-id: action-19 -->`,
        ['authenticated-user'],
        [],
      );
    });

    it('prepends full title before existing body when title exceeds limit and body is provided', async () => {
      issueRepository.get.mockResolvedValue(null);
      const longTitle = 'B'.repeat(257);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-20',
          pjcode: 'acme',
          title: longTitle,
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
          body: 'existing body',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'acme-labs',
        'portal',
        'B'.repeat(256),
        `${'B'.repeat(257)}\n\nexisting body\n<!-- tdpm-create-action-id: action-20 -->`,
        ['authenticated-user'],
        [],
      );
    });

    it('passes title unchanged when title is exactly 256 characters', async () => {
      issueRepository.get.mockResolvedValue(null);
      const exactTitle = 'C'.repeat(256);
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-21',
          pjcode: 'acme',
          title: exactTitle,
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      await response.backgroundTask;
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'acme-labs',
        'portal',
        exactTitle,
        '<!-- tdpm-create-action-id: action-21 -->',
        ['authenticated-user'],
        [],
      );
    });

    it('completes project setup synchronously before returning 200 and does not expose backgroundTask', async () => {
      issueRepository.get.mockResolvedValue({
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/21',
        itemId: 'PVTI_sync',
      });
      const response = await handleCreateIssue(
        contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        {
          actionId: 'action-22',
          pjcode: 'acme',
          title: 'Sync task',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      expect(response.statusCode).toBe(200);
      expect(response.backgroundTask).toBeUndefined();
      expect(issueRepository.addIssueToProject).toHaveBeenCalled();
    });

    it('reports a failed post-creation step as HTTP 500 with the failed step when actionId is present', async () => {
      const setupError = new Error('project field update failed');
      issueRepository.addIssueToProject.mockRejectedValue(setupError);
      issueRepository.get.mockResolvedValue(null);
      const response = await handleCreateIssue(
        {
          ...contextWithCreateIssueProjectRepository(() => ({
            getProject: jest.fn().mockResolvedValue(projectWithStory()),
            updateStoryList: jest.fn(),
          })),
          addIssueToProjectVerifyDelaysMs: [0, 0, 0],
        },
        {
          actionId: 'action-23',
          pjcode: 'acme',
          title: 'Failing task',
          storyName: 'Portal redesign',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      expect(response.statusCode).toBe(500);
      expect(response.body).toMatchObject({
        ok: false,
        issueCreated: true,
        failedStep: 'addIssueToProject',
        error: 'project field update failed',
      });
      expect(response.body).toHaveProperty('issueUrl', expect.any(String));
    });

    it('resumes the remaining updateStory step under the same actionId without creating or adding again', async () => {
      const issueUrl = 'https://github.com/acme-labs/portal/issues/77';
      issueRepository.createNewIssue.mockResolvedValue(77);
      issueRepository.updateStory.mockRejectedValueOnce(
        new Error('story update failed'),
      );
      const operationContext = contextWithCreateIssueProjectRepository(() => ({
        getProject: jest.fn().mockResolvedValue(projectWithStory()),
        updateStoryList: jest.fn(),
      }));
      const body = {
        actionId: 'action-resume-update-story',
        pjcode: 'acme',
        title: 'Resume story task',
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
      };

      const first = await handleCreateIssue(operationContext, body);
      const second = await handleCreateIssue(operationContext, body);

      expect(first.statusCode).toBe(500);
      expect(first.body).toEqual(
        expect.objectContaining({
          ok: false,
          issueCreated: true,
          failedStep: 'updateStory',
          issueUrl,
        }),
      );
      expect(second).toEqual({
        statusCode: 200,
        body: { ok: true, issueUrl },
      });
      expect(issueRepository.updateStory).toHaveBeenCalledTimes(2);
      expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
    });

    describe('workflow-destination project binding', () => {
      const viewedProject: Project = {
        ...projectWithStory(),
        id: 'PVT_viewed',
        url: 'https://github.com/orgs/acme/projects/1',
        story: {
          name: 'Story',
          fieldId: 'viewedStoryField',
          databaseId: 1,
          stories: [
            {
              id: 'opt_viewed_story',
              name: 'Viewed project story',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
        agent: {
          name: 'Agent',
          fieldId: 'viewedAgentField',
          options: [
            {
              id: 'agent_opt_viewed',
              name: 'developer',
              color: 'BLUE',
              description: '',
            },
          ],
        },
      };

      const workflowOwningProject: Project = {
        ...projectWithStory(),
        id: 'PVT_workflow_owner',
        url: 'https://github.com/orgs/fleet-org/projects/9',
        story: {
          name: 'Story',
          fieldId: 'workflowStoryField',
          databaseId: 2,
          stories: [
            {
              id: 'opt_workflow_story',
              name: 'Fleet task',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
        agent: {
          name: 'Agent',
          fieldId: 'workflowAgentField',
          options: [
            {
              id: 'agent_opt_workflow',
              name: 'developer',
              color: 'BLUE',
              description: '',
            },
          ],
        },
      };

      it('binds the created issue to the workflow-owning project, not the viewed pjcode project, when nameWithOwner matches the configured workflow repository', async () => {
        const createdIssue: Issue = {
          ...mock<Issue>(),
          url: 'https://github.com/fleet-org/fleet-repo/issues/42',
          itemId: 'PVTI_fleet',
        };
        issueRepository.get.mockResolvedValue(createdIssue);

        const workflowContext: ConsoleOperationContext = {
          ...contextForProject(viewedProject),
          workflowRepositoryNameWithOwner: 'fleet-org/fleet-repo',
          resolveWorkflowProjectBinding: async () => ({
            pjcode: 'fleet-pjcode',
            project: workflowOwningProject,
          }),
        };

        const response = await handleCreateIssue(workflowContext, {
          actionId: 'action-24',
          pjcode: 'acme',
          title: 'Fleet task title',
          storyName: 'Fleet task',
          nameWithOwner: 'fleet-org/fleet-repo',
          agentOptionId: 'agent_opt_workflow',
        });

        expect(response.statusCode).toBe(200);
        await response.backgroundTask;
        expect(issueRepository.addIssueToProject).toHaveBeenCalledWith(
          workflowOwningProject,
          'https://github.com/fleet-org/fleet-repo/issues/42',
        );
        expect(issueRepository.updateStory).toHaveBeenCalledWith(
          expect.objectContaining({ story: workflowOwningProject.story }),
          createdIssue,
          'opt_workflow_story',
        );
        expect(issueRepository.setIssueAgentField).toHaveBeenCalledWith(
          'https://github.com/fleet-org/fleet-repo/issues/42',
          expect.objectContaining({ agent: workflowOwningProject.agent }),
          'agent_opt_workflow',
        );
        expect(issueRepository.addIssueToProject).not.toHaveBeenCalledWith(
          viewedProject,
          expect.anything(),
        );
      });

      it('falls back to the pjcode-resolved project exactly as today when no workflow project binding resolver is configured, even when nameWithOwner matches the configured workflow repository', async () => {
        const storyProject = projectWithStory();
        const createdIssue: Issue = {
          ...mock<Issue>(),
          url: 'https://github.com/acme-labs/portal/issues/42',
          itemId: 'PVTI_new',
        };
        issueRepository.get.mockResolvedValue(createdIssue);

        const contextWithUnconfiguredWorkflowResolver: ConsoleOperationContext =
          {
            ...contextWithCreateIssueProjectRepository(() => ({
              getProject: jest.fn().mockResolvedValue(storyProject),
              updateStoryList: jest.fn(),
            })),
            workflowRepositoryNameWithOwner: 'acme-labs/portal',
            resolveWorkflowProjectBinding: null,
          };

        const response = await handleCreateIssue(
          contextWithUnconfiguredWorkflowResolver,
          {
            actionId: 'action-25',
            pjcode: 'acme',
            title: 'New task title',
            storyName: 'Portal redesign',
            nameWithOwner: 'acme-labs/portal',
          },
        );

        expect(response.statusCode).toBe(200);
        await response.backgroundTask;
        expect(issueRepository.addIssueToProject).toHaveBeenCalledWith(
          storyProject,
          'https://github.com/acme-labs/portal/issues/42',
        );
        expect(issueRepository.updateStory).toHaveBeenCalledWith(
          expect.objectContaining({ story: storyProject.story }),
          createdIssue,
          'opt_blue',
        );
      });
    });
    describe('listing-based recovery after an ambiguous create', () => {
      type ListingStep = 'found' | 'empty' | 'fail';
      const recoveredUrl = 'https://github.com/acme-labs/portal/issues/77';
      const recoveredIssue: Issue = {
        ...mock<Issue>(),
        url: recoveredUrl,
        itemId: 'PVTI_recovered',
      };
      const markerLine = (actionId: string) =>
        `<!-- tdpm-create-action-id: ${actionId} -->`;
      const listedMatch = (title: string, actionId: string) => [
        {
          url: recoveredUrl,
          title,
          number: '77',
          body: `Task body\n\n${markerLine(actionId)}`,
        },
      ];
      let duplicateSweeperSchedule: jest.Mock;
      const listingContext = (): ConsoleOperationContext => {
        duplicateSweeperSchedule = jest.fn();
        return {
          ...contextWithCreateIssueProjectRepository(() => ({
            getProject: jest.fn().mockResolvedValue(projectWithStory()),
            updateStoryList: jest.fn(),
          })),
          duplicateSweeper: { schedule: duplicateSweeperSchedule },
        };
      };
      const createBody = (title: string, actionId: string) => ({
        pjcode: 'acme',
        title,
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
        actionId,
      });
      const runCreate = async (body: ReturnType<typeof createBody>) => {
        const pending = handleCreateIssue(listingContext(), body);
        await jest.runAllTimersAsync();
        return pending;
      };
      const ambiguousFailure = (): Error => new Error('response lost');
      const listingFailures: Array<[string, () => Error]> = [
        ['a network error', () => new Error('network unreachable')],
        [
          'a 503 response',
          () =>
            Object.assign(new Error('Service Unavailable'), { status: 503 }),
        ],
      ];
      const applyListingSteps = (
        steps: ListingStep[],
        title: string,
        actionId: string,
      ): void => {
        for (const step of steps) {
          if (step === 'fail') {
            issueRepository.listIssuesCreatedSince.mockRejectedValueOnce(
              new Error('network unreachable'),
            );
          } else {
            issueRepository.listIssuesCreatedSince.mockResolvedValueOnce(
              step === 'found' ? listedMatch(title, actionId) : [],
            );
          }
        }
      };

      beforeEach(() => {
        jest.useFakeTimers();
        issueRepository.get.mockResolvedValue(recoveredIssue);
        issueRepository.listIssuesCreatedSince.mockResolvedValue([]);
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('adopts the issue found by the first listing attempt and creates nothing again', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        issueRepository.createNewIssue.mockRejectedValueOnce(
          ambiguousFailure(),
        );
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce(
          listedMatch('Listed task', 'listing-first-attempt'),
        );

        const response = await runCreate(
          createBody('Listed task', 'listing-first-attempt'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: recoveredUrl },
        });
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
        // one pre-create lookup by action id, then the listing after the ambiguous create
        expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledTimes(2);
        expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledWith(
          expect.objectContaining({
            creator: 'authenticated-user',
            title: 'Listed task',
            actionId: 'listing-first-attempt',
          }),
        );
        expect(issueRepository.addIssueToProject).toHaveBeenCalledWith(
          expect.anything(),
          recoveredUrl,
        );
        expect(issueRepository.updateStory).toHaveBeenCalledWith(
          expect.anything(),
          recoveredIssue,
          'opt_blue',
        );
      });

      it('lists the creator issues with no since bound', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        issueRepository.createNewIssue.mockRejectedValueOnce(
          ambiguousFailure(),
        );
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce(
          listedMatch('Sub-second task', 'listing-since-margin'),
        );

        const response = await runCreate(
          createBody('Sub-second task', 'listing-since-margin'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: recoveredUrl },
        });
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
        expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledWith(
          expect.objectContaining({
            creator: 'authenticated-user',
            title: 'Sub-second task',
          }),
        );
        const [listingQuery] =
          issueRepository.listIssuesCreatedSince.mock.calls[0];
        expect(listingQuery).not.toHaveProperty('since');
      });

      describe('creation-time bound of the creator listing', () => {
        const retentionMs = 24 * 60 * 60 * 1000;
        const marginMs = 600_000;
        const requestedAtMs = Date.parse('2026-03-01T09:00:00.000Z');

        beforeEach(() => {
          jest.setSystemTime(requestedAtMs);
        });

        const listingBounds = (): Array<number | undefined> =>
          issueRepository.listIssuesCreatedSince.mock.calls.map(
            ([query]) => query.createdNotBeforeMs,
          );

        it('bounds the pre-create lookup of a fresh request with no stored record at the request time minus the action result retention and ten minutes', async () => {
          issueRepository.createNewIssue.mockResolvedValueOnce(77);

          const response = await runCreate(
            createBody('Fresh bounded task', 'fresh-bounded-lookup'),
          );

          expect(response.statusCode).toBe(200);
          expect(listingBounds().length).toBeGreaterThan(0);
          expect(listingBounds()).toEqual(
            listingBounds().map(() => requestedAtMs - retentionMs - marginMs),
          );
        });

        it('bounds every listing of a fresh request whose create is ambiguous and whose listing window finds nothing at the request time minus the action result retention and ten minutes', async () => {
          issueRepository.createNewIssue
            .mockRejectedValueOnce(ambiguousFailure())
            .mockResolvedValueOnce(77);

          const response = await runCreate(
            createBody('Fresh unlisted task', 'fresh-bounded-window'),
          );

          expect(response).toEqual({
            statusCode: 200,
            body: { ok: true, issueUrl: recoveredUrl },
          });
          expect(listingBounds()).toEqual(
            Array.from(
              { length: 13 },
              () => requestedAtMs - retentionMs - marginMs,
            ),
          );
        });

        it('bounds every listing of a fresh request that adopts the issue found after an ambiguous create at the request time minus the action result retention and ten minutes', async () => {
          issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
          issueRepository.createNewIssue.mockRejectedValueOnce(
            ambiguousFailure(),
          );
          issueRepository.listIssuesCreatedSince.mockResolvedValueOnce(
            listedMatch('Fresh adopted task', 'fresh-bounded-adopt'),
          );

          const response = await runCreate(
            createBody('Fresh adopted task', 'fresh-bounded-adopt'),
          );

          expect(response).toEqual({
            statusCode: 200,
            body: { ok: true, issueUrl: recoveredUrl },
          });
          expect(listingBounds()).toEqual([
            requestedAtMs - retentionMs - marginMs,
            requestedAtMs - retentionMs - marginMs,
          ]);
        });

        it('bounds every listing of a request with a prior attempt record at the recorded time minus ten minutes', async () => {
          const recordedAtMs = requestedAtMs - 3 * 60 * 60 * 1000;
          const priorCreatedUrl =
            'https://github.com/acme-labs/portal/issues/77';
          issueRepository.listIssuesCreatedSince.mockResolvedValue([
            {
              url: 'https://github.com/acme-labs/portal/issues/70',
              title: 'Prior attempt task',
              number: '70',
              body: `Task body\n\n${markerLine('prior-attempt-bound')}`,
            },
            {
              url: priorCreatedUrl,
              title: 'Prior attempt task',
              number: '77',
              body: `Task body\n\n${markerLine('prior-attempt-bound')}`,
            },
          ]);
          const context: ConsoleOperationContext = {
            ...listingContext(),
            actionOnceClaimed: true,
            priorAttempt: {
              recordedAtMs,
              statusCode: 500,
              body: {
                ok: false,
                issueCreated: true,
                issueUrl: priorCreatedUrl,
                completedSteps: [],
                duplicateCheckPending: true,
              },
            },
          };

          const pending = handleCreateIssue(
            context,
            createBody('Prior attempt task', 'prior-attempt-bound'),
          );
          await jest.runAllTimersAsync();
          await pending;

          expect(listingBounds().length).toBeGreaterThan(0);
          expect(listingBounds()).toEqual(
            listingBounds().map(() => recordedAtMs - marginMs),
          );
        });

        it('bounds every listing at the earlier of the stored record time or the retention window minus ten minutes and the time a valid queued age reaches back to minus one hour', async () => {
          const minuteMs = 60 * 1000;
          const hourMs = 60 * minuteMs;
          const dayMs = 24 * hourMs;
          const clockStepToleranceMs = hourMs;
          const rows: Array<{
            label: string;
            priorRecordedAtMs: number | null;
            enqueuedAgeMs: unknown;
            expectedBoundMs: number;
          }> = [
            {
              label: 'no record and queued three days before the request',
              priorRecordedAtMs: null,
              enqueuedAgeMs: 3 * dayMs,
              expectedBoundMs: requestedAtMs - 3 * dayMs - clockStepToleranceMs,
            },
            {
              label: 'no record and queued one hour before the request',
              priorRecordedAtMs: null,
              enqueuedAgeMs: hourMs,
              expectedBoundMs: requestedAtMs - retentionMs - marginMs,
            },
            {
              label:
                'a record from two hours before the request and no queued age',
              priorRecordedAtMs: requestedAtMs - 2 * hourMs,
              enqueuedAgeMs: undefined,
              expectedBoundMs: requestedAtMs - 2 * hourMs - marginMs,
            },
            {
              label:
                'a record from two hours before the request and a queued age reaching before the record',
              priorRecordedAtMs: requestedAtMs - 2 * hourMs,
              enqueuedAgeMs: 2 * dayMs,
              expectedBoundMs: requestedAtMs - 2 * dayMs - clockStepToleranceMs,
            },
            {
              label:
                'a record from five minutes before the request and a queued age of six minutes',
              priorRecordedAtMs: requestedAtMs - 5 * minuteMs,
              enqueuedAgeMs: 6 * minuteMs,
              expectedBoundMs:
                requestedAtMs - 6 * minuteMs - clockStepToleranceMs,
            },
            {
              label: 'no record and a negative queued age',
              priorRecordedAtMs: null,
              enqueuedAgeMs: -hourMs,
              expectedBoundMs: requestedAtMs - retentionMs - marginMs,
            },
            {
              label: 'no record and a queued age sent as a string',
              priorRecordedAtMs: null,
              enqueuedAgeMs: String(3 * dayMs),
              expectedBoundMs: requestedAtMs - retentionMs - marginMs,
            },
            {
              label: 'no record and an infinite queued age',
              priorRecordedAtMs: null,
              enqueuedAgeMs: Number.POSITIVE_INFINITY,
              expectedBoundMs: requestedAtMs - retentionMs - marginMs,
            },
          ];
          const results: Array<{
            label: string;
            listed: boolean;
            bounds: Array<number | undefined>;
          }> = [];

          for (const [index, row] of rows.entries()) {
            const actionId = `queued-bound-${index}`;
            const title = `Queued bound task ${index}`;
            jest.setSystemTime(requestedAtMs);
            issueRepository.listIssuesCreatedSince.mockReset();
            issueRepository.createNewIssue.mockReset();
            const priorCreatedUrl =
              'https://github.com/acme-labs/portal/issues/77';
            let context: ConsoleOperationContext = listingContext();
            if (row.priorRecordedAtMs === null) {
              issueRepository.listIssuesCreatedSince.mockResolvedValue([]);
              issueRepository.createNewIssue.mockResolvedValueOnce(77);
            } else {
              issueRepository.listIssuesCreatedSince.mockResolvedValue([
                {
                  url: 'https://github.com/acme-labs/portal/issues/70',
                  title,
                  number: '70',
                  body: `Task body\n\n${markerLine(actionId)}`,
                },
                {
                  url: priorCreatedUrl,
                  title,
                  number: '77',
                  body: `Task body\n\n${markerLine(actionId)}`,
                },
              ]);
              context = {
                ...context,
                actionOnceClaimed: true,
                priorAttempt: {
                  recordedAtMs: row.priorRecordedAtMs,
                  statusCode: 500,
                  body: {
                    ok: false,
                    issueCreated: true,
                    issueUrl: priorCreatedUrl,
                    completedSteps: [],
                    duplicateCheckPending: true,
                  },
                },
              };
            }
            const body: Record<string, unknown> = {
              ...createBody(title, actionId),
            };
            if (row.enqueuedAgeMs !== undefined) {
              body.enqueuedAgeMs = row.enqueuedAgeMs;
            }

            const pending = handleCreateIssue(context, body);
            await jest.runAllTimersAsync();
            await pending;

            const bounds = listingBounds();
            results.push({
              label: row.label,
              listed: bounds.length > 0,
              bounds: [...new Set(bounds)],
            });
          }

          expect(results).toEqual(
            rows.map((row) => ({
              label: row.label,
              listed: true,
              bounds: [row.expectedBoundMs],
            })),
          );
        });

        it('finds the issue an earlier attempt created more than the action result retention ago and creates no duplicate when the retry carries the queued age', async () => {
          const queuedAtMs = requestedAtMs;
          const createdAtMs = queuedAtMs + 30_000;
          const retryAtMs = queuedAtMs + 25 * 60 * 60 * 1000;
          const enqueuedAgeMs = 25 * 60 * 60 * 1000 + 30_000;
          const title = 'Held create task';
          const actionId = 'held-create-retried';
          jest.setSystemTime(retryAtMs);
          issueRepository.listIssuesCreatedSince.mockImplementation(
            async (query) =>
              typeof query.createdNotBeforeMs === 'number' &&
              query.createdNotBeforeMs <= createdAtMs
                ? listedMatch(title, actionId)
                : [],
          );
          issueRepository.createNewIssue.mockResolvedValue(78);

          const pending = handleCreateIssue(listingContext(), {
            ...createBody(title, actionId),
            enqueuedAgeMs,
          });
          await jest.runAllTimersAsync();
          const response = await pending;

          expect(response).toEqual({
            statusCode: 200,
            body: { ok: true, issueUrl: recoveredUrl },
          });
          expect(issueRepository.createNewIssue).not.toHaveBeenCalled();
        });

        it('finds the issue an earlier attempt created and creates no duplicate when the device clock ran fifty minutes ahead while the create was queued and was corrected before the retry', async () => {
          const minuteMs = 60 * 1000;
          const hourMs = 60 * minuteMs;
          const queuedAtMs = requestedAtMs;
          const createdAtMs = queuedAtMs + 2_000;
          const retryAtMs = queuedAtMs + 25 * hourMs;
          const enqueuedAgeMs = 25 * hourMs - 50 * minuteMs;
          const title = 'Clock stepped held create task';
          const actionId = 'held-create-clock-stepped';
          jest.setSystemTime(retryAtMs);
          issueRepository.listIssuesCreatedSince.mockImplementation(
            async (query) =>
              typeof query.createdNotBeforeMs === 'number' &&
              query.createdNotBeforeMs <= createdAtMs
                ? listedMatch(title, actionId)
                : [],
          );
          issueRepository.createNewIssue.mockResolvedValue(78);

          const pending = handleCreateIssue(listingContext(), {
            ...createBody(title, actionId),
            enqueuedAgeMs,
          });
          await jest.runAllTimersAsync();
          const response = await pending;

          expect(response).toEqual({
            statusCode: 200,
            body: { ok: true, issueUrl: recoveredUrl },
          });
          expect(issueRepository.createNewIssue).not.toHaveBeenCalled();
        });
      });

      it('does not adopt a same-title issue without the marker and recreates once under the same actionId', async () => {
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);
        const unmarkedItem = {
          url: 'https://github.com/acme-labs/portal/issues/5',
          title: 'Unmarked task',
          number: '5',
          body: 'Written by a person, no marker',
        };
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
          unmarkedItem,
        ]);

        const response = await runCreate(
          createBody('Unmarked task', 'unmarked-same-title'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: recoveredUrl },
        });
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(2);
        expect(issueRepository.createNewIssue.mock.calls[1][3]).toMatch(
          /<!-- tdpm-create-action-id: unmarked-same-title -->$/,
        );
      });

      it('adopts the issue found by the second listing attempt after a listing without it', async () => {
        issueRepository.createNewIssue.mockRejectedValueOnce(
          ambiguousFailure(),
        );
        issueRepository.listIssuesCreatedSince
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce(
            listedMatch('Lagged task', 'listing-second-attempt'),
          );

        const response = await runCreate(
          createBody('Lagged task', 'listing-second-attempt'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: recoveredUrl },
        });
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
        expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledTimes(2);
      });

      it('creates the issue once more under the same action when the whole listing window finds nothing', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);

        const response = await runCreate(
          createBody('Unlisted task', 'listing-not-found'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: recoveredUrl },
        });
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(2);
        expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledTimes(
          13,
        );
        expect(
          issueRepository.listIssuesCreatedSince.mock.calls.every(
            ([query]) => query.title === 'Unlisted task',
          ),
        ).toBe(true);
        expect(
          issueRepository.listIssuesCreatedSince.mock.calls.every(
            ([query]) => !('since' in query),
          ),
        ).toBe(true);
      });

      const originalIssueUrl = 'https://github.com/acme-labs/portal/issues/70';
      const createdIssueUrl = 'https://github.com/acme-labs/portal/issues/77';
      const listedIssueAt = (
        issueUrl: string,
        title: string,
        actionId: string,
      ) => ({
        url: issueUrl,
        title,
        number: issueUrl.slice(issueUrl.lastIndexOf('/') + 1),
        body: `Task body\n\n${markerLine(actionId)}`,
      });
      const emptyListingAttempts = (count: number): void => {
        for (let attempt = 0; attempt < count; attempt += 1) {
          issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        }
      };

      it('waits about 30 seconds of listing attempts before it recreates the issue', async () => {
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);
        const pending = handleCreateIssue(
          listingContext(),
          createBody('Slow listing task', 'listing-window-timing'),
        );

        await jest.advanceTimersByTimeAsync(29_000);
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(1_000);
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(2);

        await jest.runAllTimersAsync();
        await pending;
      });

      it('closes the newer duplicate after a recreate, keeps the oldest issue and returns it', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);
        emptyListingAttempts(6);
        issueRepository.listIssuesCreatedSince.mockResolvedValue([
          listedIssueAt(
            originalIssueUrl,
            'Duplicate task',
            'close-newer-duplicate',
          ),
          listedIssueAt(
            createdIssueUrl,
            'Duplicate task',
            'close-newer-duplicate',
          ),
        ]);

        const response = await runCreate(
          createBody('Duplicate task', 'close-newer-duplicate'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: originalIssueUrl },
        });
        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
          createdIssueUrl,
          'not_planned',
        );
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
          createdIssueUrl,
          expect.stringContaining(originalIssueUrl),
        );
        expect(issueRepository.addIssueToProject).toHaveBeenCalledWith(
          expect.anything(),
          originalIssueUrl,
        );
      });

      it('keeps the original issue when it becomes visible only during the duplicate check', async () => {
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);
        emptyListingAttempts(6 + 5);
        issueRepository.listIssuesCreatedSince.mockResolvedValue([
          listedIssueAt(originalIssueUrl, 'Lagged task', 'lagged-original'),
          listedIssueAt(createdIssueUrl, 'Lagged task', 'lagged-original'),
        ]);

        const response = await runCreate(
          createBody('Lagged task', 'lagged-original'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: originalIssueUrl },
        });
        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
          createdIssueUrl,
          'not_planned',
        );
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalledWith(
          originalIssueUrl,
          expect.anything(),
        );
      });

      it('reports a failed duplicate close as success on the kept issue and leaves the retry to the duplicate sweep', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);
        emptyListingAttempts(6);
        issueRepository.listIssuesCreatedSince.mockResolvedValue([
          listedIssueAt(
            originalIssueUrl,
            'Refused close task',
            'refused-close',
          ),
          listedIssueAt(createdIssueUrl, 'Refused close task', 'refused-close'),
        ]);
        issueRepository.closeIssueByUrl.mockRejectedValueOnce(
          new Error('close refused'),
        );

        const response = await runCreate(
          createBody('Refused close task', 'refused-close'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: originalIssueUrl },
        });
        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
          createdIssueUrl,
          'not_planned',
        );
        expect(duplicateSweeperSchedule).toHaveBeenCalledTimes(1);
        expect(duplicateSweeperSchedule).toHaveBeenCalledWith(
          expect.objectContaining({ keptIssueUrl: originalIssueUrl }),
        );
      });

      it('registers the duplicate sweep once after a recreate with the kept issue, the creator and the requested settings', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);
        emptyListingAttempts(6);
        issueRepository.listIssuesCreatedSince.mockResolvedValue([
          listedIssueAt(originalIssueUrl, 'Swept task', 'swept-task'),
          listedIssueAt(createdIssueUrl, 'Swept task', 'swept-task'),
        ]);

        const response = await runCreate(
          createBody('Swept task', 'swept-task'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: originalIssueUrl },
        });
        expect(duplicateSweeperSchedule).toHaveBeenCalledTimes(1);
        expect(duplicateSweeperSchedule).toHaveBeenCalledWith(
          expect.objectContaining({
            actionId: 'swept-task',
            nameWithOwner: 'acme-labs/portal',
            creator: 'authenticated-user',
            title: 'Swept task',
            keptIssueUrl: originalIssueUrl,
          }),
        );
      });

      it('keeps the recreated issue and still succeeds when the duplicate listing is unavailable during the settle', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);
        emptyListingAttempts(6);
        issueRepository.listIssuesCreatedSince.mockRejectedValue(
          new Error('network unreachable'),
        );

        const response = await runCreate(
          createBody('Unlisted settle task', 'unlisted-settle'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: createdIssueUrl },
        });
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
        expect(duplicateSweeperSchedule).toHaveBeenCalledTimes(1);
        expect(duplicateSweeperSchedule).toHaveBeenCalledWith(
          expect.objectContaining({ keptIssueUrl: createdIssueUrl }),
        );
      });

      it('creates the issue once under the same action when a same-key retry with a pending intent finds nothing', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);
        issueRepository.listIssuesCreatedSince.mockRejectedValueOnce(
          new Error('network unreachable'),
        );
        const body = createBody('Pending intent task', 'pending-intent-retry');

        const first = await runCreate(body);
        const createCallsAfterFirst =
          issueRepository.createNewIssue.mock.calls.length;
        const second = await runCreate(body);

        expect(first.statusCode).toBeGreaterThanOrEqual(500);
        expect(createCallsAfterFirst).toBe(1);
        expect(second).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: recoveredUrl },
        });
        expect(
          issueRepository.createNewIssue.mock.calls.length -
            createCallsAfterFirst,
        ).toBe(1);
      });

      it('recreates again under the same actionId in a later request after a recreate rejected with a definite 422, because GitHub did not create the issue', async () => {
        const recreatedUrl = 'https://github.com/acme-labs/portal/issues/78';
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockRejectedValueOnce(
            Object.assign(new Error('Validation Failed'), { status: 422 }),
          )
          .mockResolvedValueOnce(78);
        const body = createBody('Rejected recreate', 'rejected-recreate');

        const first = await runCreate(body);
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(2);
        const listingCallsAfterFirst =
          issueRepository.listIssuesCreatedSince.mock.calls.length;
        const second = await runCreate(body);

        expect(first.statusCode).toBe(500);
        expect(first.body).toHaveProperty('issueCreated', false);
        expect(
          issueRepository.listIssuesCreatedSince.mock.calls.length -
            listingCallsAfterFirst,
        ).toBe(12);
        expect(second).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: recreatedUrl },
        });
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(3);
        expect(issueRepository.createNewIssue.mock.calls[2][3]).toMatch(
          /<!-- tdpm-create-action-id: rejected-recreate -->/,
        );
      });

      it('never repeats a recreate after an ambiguous recreate, so a later request whose listing finds nothing does not create again', async () => {
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockRejectedValueOnce(ambiguousFailure());
        const body = createBody(
          'Recreate once task',
          'recreate-once-per-action',
        );

        const first = await runCreate(body);
        const listingCallsAfterFirst =
          issueRepository.listIssuesCreatedSince.mock.calls.length;
        const second = await runCreate(body);

        expect(first.statusCode).toBe(500);
        expect(first.body).not.toHaveProperty('issueCreated');
        expect(second.statusCode).toBe(500);
        expect(second.body).not.toHaveProperty('issueCreated');
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(2);
        expect(
          issueRepository.listIssuesCreatedSince.mock.calls.length -
            listingCallsAfterFirst,
        ).toBe(6);
      });

      it('settles the duplicate check with the creator from the create attempt, so a second lookup failure cannot skip the settle', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);
        emptyListingAttempts(6);
        issueRepository.listIssuesCreatedSince.mockResolvedValue([
          listedIssueAt(originalIssueUrl, 'Lookup task', 'single-lookup'),
          listedIssueAt(createdIssueUrl, 'Lookup task', 'single-lookup'),
        ]);
        issueRepository.getAuthenticatedUserLogin
          .mockResolvedValueOnce('authenticated-user')
          .mockRejectedValueOnce(new Error('transient lookup failure'));

        const response = await runCreate(
          createBody('Lookup task', 'single-lookup'),
        );

        expect(response).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: originalIssueUrl },
        });
        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
          createdIssueUrl,
          'not_planned',
        );
        expect(duplicateSweeperSchedule).toHaveBeenCalledWith(
          expect.objectContaining({
            keptIssueUrl: originalIssueUrl,
            creator: 'authenticated-user',
          }),
        );
      });

      it('does not report success when the creator lookup fails on a resubmitted issue before its duplicate check, and the next attempt settles it', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValue([
          listedIssueAt(originalIssueUrl, 'Retry lookup task', 'retry-lookup'),
          listedIssueAt(createdIssueUrl, 'Retry lookup task', 'retry-lookup'),
        ]);
        issueRepository.getAuthenticatedUserLogin.mockRejectedValueOnce(
          new Error('transient lookup failure'),
        );
        const context: ConsoleOperationContext = {
          ...listingContext(),
          actionOnceClaimed: true,
          priorAttempt: {
            recordedAtMs: Date.now(),
            statusCode: 500,
            body: {
              ok: false,
              issueCreated: true,
              issueUrl: createdIssueUrl,
              completedSteps: [],
              duplicateCheckPending: true,
            },
          },
        };
        const body = createBody('Retry lookup task', 'retry-lookup');

        const failed = handleCreateIssue(context, body);
        await jest.runAllTimersAsync();
        const first = await failed;

        expect(first.statusCode).toBe(500);
        expect(first.body).toEqual(
          expect.objectContaining({
            ok: false,
            issueCreated: true,
            issueUrl: createdIssueUrl,
          }),
        );
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();

        const retried = handleCreateIssue(context, body);
        await jest.runAllTimersAsync();
        const second = await retried;

        expect(second).toEqual({
          statusCode: 200,
          body: { ok: true, issueUrl: originalIssueUrl },
        });
        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
          createdIssueUrl,
          'not_planned',
        );
      });

      it.each([
        ['a network error', () => new Error('network unreachable')],
        [
          'a 503 response',
          () =>
            Object.assign(new Error('Service Unavailable'), { status: 503 }),
        ],
      ])(
        'settles the duplicates of a legacy action with no stored creator when the creator lookup fails with %s, keeps the created issue, and logs the lookup failure',
        async (_name, lookupFailure) => {
          const consoleErrorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
          const actionId = 'legacy-lookup-failure';
          issueRepository.getAuthenticatedUserLogin.mockRejectedValueOnce(
            lookupFailure(),
          );
          issueRepository.listIssuesCreatedSince.mockResolvedValue([
            {
              ...listedIssueAt(originalIssueUrl, 'Legacy task', actionId),
              state: 'open',
            },
            {
              ...listedIssueAt(createdIssueUrl, 'Legacy task', actionId),
              state: 'open',
            },
          ]);
          const context: ConsoleOperationContext = {
            ...listingContext(),
            duplicateSweeper: createDuplicateSweeper({
              storeDir: baseDir,
              resolveIssueRepository: () => issueRepository,
            }),
            actionOnceClaimed: true,
            priorAttempt: {
              recordedAtMs: Date.now(),
              statusCode: 500,
              body: {
                ok: false,
                issueCreated: true,
                issueUrl: originalIssueUrl,
                completedSteps: [],
                duplicateCheckPending: true,
              },
            },
          };

          await handleCreateIssue(context, createBody('Legacy task', actionId));
          await jest.runAllTimersAsync();

          expect(consoleErrorSpy).toHaveBeenCalledWith(
            '[handleCreateIssue] duplicate check creator lookup failed:',
            expect.any(Error),
          );
          expect(issueRepository.createNewIssue).not.toHaveBeenCalled();
          expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
            createdIssueUrl,
            'not_planned',
          );
          expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalledWith(
            originalIssueUrl,
            expect.anything(),
          );
          consoleErrorSpy.mockRestore();
        },
      );

      it('completes project placement, Story and Agent on the issue the duplicate sweep adopts after an unconfirmed create, without a resubmission', async () => {
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
        const actionId = 'adopt-unconfirmed-create';
        const agentField = {
          name: 'Agent',
          fieldId: 'agentField',
          options: [
            {
              id: 'agent_opt_developer',
              name: 'developer',
              color: 'GRAY' as const,
              description: '',
            },
          ],
        };
        const projectWithAgent: Project = {
          ...projectWithStory(),
          agent: agentField,
        };
        const context: ConsoleOperationContext = {
          ...contextWithCreateIssueProjectRepository(
            () => ({
              getProject: jest.fn().mockResolvedValue(projectWithAgent),
              updateStoryList: jest.fn(),
            }),
            projectWithAgent,
          ),
          duplicateSweeper: createDuplicateSweeper({
            storeDir: baseDir,
            resolveIssueRepository: () => issueRepository,
          }),
        };
        issueRepository.createNewIssue.mockRejectedValueOnce(
          ambiguousFailure(),
        );
        issueRepository.listIssuesCreatedSince
          .mockRejectedValueOnce(new Error('network unreachable'))
          .mockResolvedValue([
            {
              ...listedIssueAt(originalIssueUrl, 'Adopted task', actionId),
              state: 'open',
            },
          ]);

        const first = await handleCreateIssue(context, {
          ...createBody('Adopted task', actionId),
          agentOptionId: 'agent_opt_developer',
        });
        expect(first.statusCode).toBe(500);

        await jest.runAllTimersAsync();

        const record = consoleActionResultStore.readConsoleActionRecords(
          baseDir,
          Date.now(),
        )[actionId];
        expect(record?.statusCode).toBeGreaterThanOrEqual(200);
        expect(record?.statusCode).toBeLessThan(300);
        expect(record?.body).toMatchObject({
          ok: true,
          issueUrl: originalIssueUrl,
        });
        expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
        expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
        expect(issueRepository.addIssueToProject).toHaveBeenCalledWith(
          expect.anything(),
          originalIssueUrl,
        );
        expect(issueRepository.updateStory).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateStory).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'opt_blue',
        );
        expect(issueRepository.setIssueAgentField).toHaveBeenCalledTimes(1);
        expect(issueRepository.setIssueAgentField).toHaveBeenCalledWith(
          originalIssueUrl,
          expect.anything(),
          'agent_opt_developer',
        );
      });

      it('adopts an issue that the duplicate sweep finds after an unconfirmed create, so a resubmission with the same action completes as created without creating again', async () => {
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockRejectedValueOnce(ambiguousFailure());
        const sweepRepository = mock<IssueRepository>();
        sweepRepository.listIssuesCreatedSince.mockResolvedValue([
          {
            ...listedIssueAt(originalIssueUrl, 'Late task', 'late-visible'),
            state: 'open',
          },
        ]);
        const context: ConsoleOperationContext = {
          ...listingContext(),
          duplicateSweeper: createDuplicateSweeper({
            storeDir: baseDir,
            resolveIssueRepository: () => sweepRepository,
          }),
        };
        const body = createBody('Late task', 'late-visible');

        const pending = handleCreateIssue(context, body);
        await jest.runAllTimersAsync();
        const first = await pending;
        const createCallsAfterFirst =
          issueRepository.createNewIssue.mock.calls.length;
        const resubmitted = handleCreateIssue(context, body);
        await jest.runAllTimersAsync();
        const second = await resubmitted;

        expect(first.statusCode).toBe(500);
        expect(createCallsAfterFirst).toBe(2);
        expect(second.statusCode).toBe(200);
        expect(second.body).toMatchObject({
          ok: true,
          issueUrl: originalIssueUrl,
        });
        expect(issueRepository.addIssueToProject).toHaveBeenCalledWith(
          expect.anything(),
          originalIssueUrl,
        );
        expect(issueRepository.createNewIssue.mock.calls.length).toBe(
          createCallsAfterFirst,
        );
      });

      it('keeps the creator in the progress record, so a resubmission that fails after the duplicate check does not look it up again', async () => {
        issueRepository.createNewIssue
          .mockRejectedValueOnce(ambiguousFailure())
          .mockResolvedValueOnce(77);
        emptyListingAttempts(6);
        issueRepository.listIssuesCreatedSince.mockResolvedValue([
          listedIssueAt(originalIssueUrl, 'Board task', 'board-retry'),
          listedIssueAt(createdIssueUrl, 'Board task', 'board-retry'),
        ]);
        issueRepository.addIssueToProject.mockRejectedValueOnce(
          new Error('board unavailable'),
        );
        issueRepository.get.mockResolvedValue(null);
        const body = createBody('Board task', 'board-retry');

        const first = await runCreate(body);
        const lookupsAfterFirst =
          issueRepository.getAuthenticatedUserLogin.mock.calls.length;
        issueRepository.get.mockResolvedValue(recoveredIssue);
        const second = await runCreate(body);

        expect(first.statusCode).toBe(500);
        expect(
          issueRepository.getAuthenticatedUserLogin.mock.calls.length,
        ).toBe(lookupsAfterFirst);
        expect(second.statusCode).toBe(200);
        expect(second.body).toMatchObject({
          ok: true,
          issueUrl: originalIssueUrl,
        });
      });

      it('does not create again when the recreated flag cannot be recorded after an ambiguous recreate', async () => {
        const writeRecord = consoleActionResultStore.writeConsoleActionRecord;
        const writeSpy = jest
          .spyOn(consoleActionResultStore, 'writeConsoleActionRecord')
          .mockImplementation((dir, actionId, record, nowMs) => {
            if (record.body.recreated === true) {
              throw new Error('EIO: recreated flag write failed');
            }
            return writeRecord(dir, actionId, record, nowMs);
          });
        try {
          issueRepository.createNewIssue
            .mockRejectedValueOnce(ambiguousFailure())
            .mockRejectedValueOnce(ambiguousFailure());
          const body = createBody(
            'Recreated flag write fails',
            'recreated-flag-write-fails',
          );

          const first = await runCreate(body);
          const second = await runCreate(body);

          expect(first.statusCode).toBe(500);
          expect(first.body).not.toHaveProperty('issueCreated');
          expect(second.statusCode).toBe(500);
          expect(second.body).not.toHaveProperty('issueCreated');
          expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
        } finally {
          writeSpy.mockRestore();
        }
      });

      test.each(listingFailures)(
        'returns a retryable server error without issueCreated false when the listing fails with %s',
        async (_label, listingError) => {
          issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
          issueRepository.createNewIssue.mockRejectedValueOnce(
            ambiguousFailure(),
          );
          issueRepository.listIssuesCreatedSince.mockRejectedValueOnce(
            listingError(),
          );

          const response = await runCreate(
            createBody('Unreachable listing', 'listing-unavailable'),
          );

          expect(response.statusCode).toBeGreaterThanOrEqual(500);
          expect(response.statusCode).toBeLessThan(600);
          expect(
            isRecord(response.body) && response.body.issueCreated === false,
          ).toBe(false);
          expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
        },
      );

      test.each(listingFailures)(
        'adopts the issue on a same-key retry after the listing failed with %s',
        async (_label, listingError) => {
          issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
          issueRepository.createNewIssue.mockRejectedValueOnce(
            ambiguousFailure(),
          );
          issueRepository.listIssuesCreatedSince
            .mockRejectedValueOnce(listingError())
            .mockResolvedValueOnce(
              listedMatch('Unreachable listing', 'listing-unavailable-found'),
            );
          const body = createBody(
            'Unreachable listing',
            'listing-unavailable-found',
          );

          await runCreate(body);
          const retry = await runCreate(body);

          expect(retry).toEqual({
            statusCode: 200,
            body: { ok: true, issueUrl: recoveredUrl },
          });
          expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
        },
      );

      test.each(listingFailures)(
        'creates the issue once on a same-key retry when the listing failed with %s and then finds nothing',
        async (_label, listingError) => {
          issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
          issueRepository.createNewIssue
            .mockRejectedValueOnce(ambiguousFailure())
            .mockResolvedValueOnce(77);
          issueRepository.listIssuesCreatedSince
            .mockRejectedValueOnce(listingError())
            .mockResolvedValueOnce([]);
          const body = createBody(
            'Unreachable then empty',
            'listing-unavailable-empty',
          );

          const first = await runCreate(body);
          const createCallsAfterFirst =
            issueRepository.createNewIssue.mock.calls.length;
          const retry = await runCreate(body);

          expect(first.statusCode).toBeGreaterThanOrEqual(500);
          expect(createCallsAfterFirst).toBe(1);
          expect(retry).toEqual({
            statusCode: 200,
            body: { ok: true, issueUrl: recoveredUrl },
          });
          expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(2);
        },
      );

      test.each<[string, 'resolve' | 'ambiguous', ListingStep[]]>([
        ['the first creation succeeded', 'resolve', []],
        [
          'the listing finds the issue on the first attempt',
          'ambiguous',
          ['found'],
        ],
        [
          'the listing fails once and then finds the issue',
          'ambiguous',
          ['fail', 'found'],
        ],
      ])(
        'never calls createNewIssue twice for one action when %s',
        async (_label, firstCreate, steps) => {
          issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
          const title = 'Single creation task';
          if (firstCreate === 'resolve') {
            issueRepository.createNewIssue.mockResolvedValueOnce(77);
          } else {
            issueRepository.createNewIssue.mockRejectedValueOnce(
              ambiguousFailure(),
            );
          }
          applyListingSteps(steps, title, 'single-creation-action');
          const body = createBody(title, 'single-creation-action');

          for (let attempt = 0; attempt < 3; attempt += 1) {
            await runCreate(body);
          }

          expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
        },
      );

      it('lists only issues created by the authenticated user', async () => {
        issueRepository.createNewIssue.mockRejectedValueOnce(
          ambiguousFailure(),
        );

        await runCreate(createBody('Owned by me', 'creator-scoped'));

        expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledWith(
          expect.objectContaining({ creator: 'authenticated-user' }),
        );
      });
    });

    it('resumes after the post-add read-back fails without creating a duplicate', async () => {
      const issueUrl = 'https://github.com/acme-labs/portal/issues/78';
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: issueUrl,
        itemId: 'PVTI_readback',
      };
      issueRepository.get
        .mockRejectedValueOnce(new Error('read-back failed'))
        .mockRejectedValueOnce(new Error('read-back failed'))
        .mockRejectedValueOnce(new Error('read-back failed'))
        .mockRejectedValueOnce(new Error('read-back failed'))
        .mockResolvedValue(createdIssue);
      issueRepository.createNewIssue.mockResolvedValue(78);
      const operationContext = {
        ...contextWithCreateIssueProjectRepository(() => ({
          getProject: jest.fn().mockResolvedValue(projectWithStory()),
          updateStoryList: jest.fn(),
        })),
        addIssueToProjectVerifyDelaysMs: [0, 0, 0],
      };
      const body = {
        pjcode: 'acme',
        title: 'Read-back retry',
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
        actionId: 'read-back-retry',
      };

      const first = await handleCreateIssue(operationContext, body);
      const second = await handleCreateIssue(operationContext, body);

      expect(first.statusCode).toBe(500);
      expect(first.body).toEqual(
        expect.objectContaining({
          ok: false,
          issueCreated: true,
          issueUrl,
          failedStep: 'addIssueToProject',
        }),
      );
      expect(second).toEqual({ statusCode: 200, body: { ok: true, issueUrl } });
      expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
    });

    it('fails closed when the action record directory is a regular file, without creating the issue', async () => {
      const issueUrl = 'https://github.com/acme-labs/portal/issues/79';
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: issueUrl,
        itemId: 'PVTI_file_store',
      };
      const regularFile = path.join(baseDir, 'not-a-directory');
      fs.writeFileSync(regularFile, 'not a directory');
      const operationContext = contextWithCreateIssueProjectRepository(() => ({
        getProject: jest.fn().mockResolvedValue(projectWithStory()),
        updateStoryList: jest.fn(),
      }));
      const fileContext = {
        ...operationContext,
        consoleDataOutputDir: regularFile,
      };
      issueRepository.createNewIssue.mockResolvedValue(79);
      issueRepository.get.mockResolvedValue(createdIssue);
      const body = {
        pjcode: 'acme',
        title: 'Regular file action store',
        storyName: 'Portal redesign',
        nameWithOwner: 'acme-labs/portal',
        actionId: 'regular-file-action-store',
      };

      const first = await handleCreateIssue(fileContext, body);
      const second = await handleCreateIssue(fileContext, body);

      expect(first.statusCode).toBe(500);
      expect(first.body).not.toHaveProperty('ok', true);
      expect(second.statusCode).toBe(500);
      expect(second.body).not.toHaveProperty('ok', true);
      expect(issueRepository.createNewIssue).not.toHaveBeenCalled();
    });
  });

  describe('handleReorderStory', () => {
    const projectWithOrderedStories = (): Project => ({
      ...project,
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          { id: 'opt_a', name: 'Alpha', color: 'BLUE', description: '' },
          { id: 'opt_b', name: 'Beta', color: 'GREEN', description: '' },
          { id: 'opt_c', name: 'Gamma', color: 'RED', description: '' },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    });

    const contextWithProjectRepository = (
      resolveProjectRepository: ConsoleOperationContext['resolveProjectRepository'],
      baseProject: Project = projectWithOrderedStories(),
    ): ConsoleOperationContext => ({
      ...contextForProject(baseProject),
      resolveProjectRepository,
    });

    it('returns 400 when pjcode is missing', async () => {
      const response = await handleReorderStory(context, {
        storyOptionId: 'opt_b',
        direction: 'up',
      });
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'pjcode is required' },
      });
    });

    it('returns 400 when storyOptionId is missing', async () => {
      const response = await handleReorderStory(context, {
        pjcode: 'acme',
        direction: 'up',
      });
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'storyOptionId is required' },
      });
    });

    it('returns 400 when direction is not "up" or "down"', async () => {
      const response = await handleReorderStory(context, {
        pjcode: 'acme',
        storyOptionId: 'opt_b',
        direction: 'left',
      });
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'direction must be "up" or "down"' },
      });
    });

    it('returns 502 when resolveProjectRepository is null', async () => {
      const response = await handleReorderStory(
        contextWithProjectRepository(null),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_b',
          direction: 'up',
        },
      );
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'project repository is not configured' },
      });
    });

    it('returns 400 when project is not found', async () => {
      const updateStoryList = jest.fn().mockResolvedValue([]);
      const response = await handleReorderStory(
        contextWithProjectRepository(() => ({
          updateStoryList,
          getProject: jest.fn().mockResolvedValue(projectWithOrderedStories()),
        })),
        {
          pjcode: 'unknown',
          storyOptionId: 'opt_b',
          direction: 'up',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'no project configured for pjcode "unknown"' },
      });
    });

    it('returns 400 when story option is not found', async () => {
      const updateStoryList = jest.fn().mockResolvedValue([]);
      const response = await handleReorderStory(
        contextWithProjectRepository(() => ({
          updateStoryList,
          getProject: jest.fn().mockResolvedValue(projectWithOrderedStories()),
        })),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_nonexistent',
          direction: 'up',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'story option not found' },
      });
    });

    it('returns 400 when direction is "up" and the option is already first', async () => {
      const updateStoryList = jest.fn().mockResolvedValue([]);
      const response = await handleReorderStory(
        contextWithProjectRepository(() => ({
          updateStoryList,
          getProject: jest.fn().mockResolvedValue(projectWithOrderedStories()),
        })),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_a',
          direction: 'up',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'cannot move in that direction' },
      });
    });

    it('returns 400 when direction is "down" and the option is already last', async () => {
      const updateStoryList = jest.fn().mockResolvedValue([]);
      const response = await handleReorderStory(
        contextWithProjectRepository(() => ({
          updateStoryList,
          getProject: jest.fn().mockResolvedValue(projectWithOrderedStories()),
        })),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_c',
          direction: 'down',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'cannot move in that direction' },
      });
    });

    it('swaps the target option with its neighbor, calls resolveProjectRepository updateStoryList with reordered list, and returns 200', async () => {
      const updateStoryList = jest.fn().mockResolvedValue([]);
      const getProject = jest
        .fn()
        .mockResolvedValue(projectWithOrderedStories());
      const resolveProjectRepository = jest.fn(() => ({
        updateStoryList,
        getProject,
      }));
      const response = await handleReorderStory(
        contextWithProjectRepository(resolveProjectRepository),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_b',
          direction: 'up',
        },
      );
      expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
      expect(resolveProjectRepository).toHaveBeenCalledWith(
        projectWithOrderedStories().url,
      );
      expect(updateStoryList).toHaveBeenCalledTimes(1);
      expect(updateStoryList).toHaveBeenCalledWith(
        expect.objectContaining({ id: projectWithOrderedStories().id }),
        [
          expect.objectContaining({ id: 'opt_b' }),
          expect.objectContaining({ id: 'opt_a' }),
          expect.objectContaining({ id: 'opt_c' }),
        ],
      );
    });

    it.each([
      {
        name: 'down after a target two positions below',
        storyOptionId: 'opt_a',
        direction: 'down' as const,
        targetStoryOptionId: 'opt_c',
        expectedOrder: ['opt_b', 'opt_c', 'opt_a', 'opt_d'],
      },
      {
        name: 'up before a target two positions above',
        storyOptionId: 'opt_d',
        direction: 'up' as const,
        targetStoryOptionId: 'opt_b',
        expectedOrder: ['opt_a', 'opt_d', 'opt_b', 'opt_c'],
      },
    ])(
      'places the story directly next to the visible target when moving $name',
      async ({
        storyOptionId,
        direction,
        targetStoryOptionId,
        expectedOrder,
      }) => {
        const stories = [
          {
            id: 'opt_a',
            name: 'Alpha',
            color: 'BLUE' as const,
            description: 'A',
          },
          {
            id: 'opt_b',
            name: 'Beta',
            color: 'GREEN' as const,
            description: 'B',
          },
          {
            id: 'opt_c',
            name: 'Gamma',
            color: 'RED' as const,
            description: 'C',
          },
          {
            id: 'opt_d',
            name: 'Delta',
            color: 'PURPLE' as const,
            description: 'D',
          },
        ];
        const baseProject = {
          ...projectWithOrderedStories(),
          story: {
            ...projectWithOrderedStories().story,
            stories,
          },
        };
        const updateStoryList = jest.fn().mockResolvedValue([]);
        const getProject = jest.fn().mockResolvedValue(baseProject);
        const response = await handleReorderStory(
          contextWithProjectRepository(() => ({ updateStoryList, getProject })),
          {
            pjcode: 'acme',
            storyOptionId,
            direction,
            targetStoryOptionId,
          },
        );

        expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
        expect(updateStoryList).toHaveBeenCalledWith(
          expect.anything(),
          expectedOrder.map((id) => stories.find((story) => story.id === id)),
        );
      },
    );

    it('returns 400 and does not write when the reorder target is unknown', async () => {
      const updateStoryList = jest.fn().mockResolvedValue([]);
      const response = await handleReorderStory(
        contextWithProjectRepository(() => ({
          updateStoryList,
          getProject: jest.fn().mockResolvedValue(projectWithOrderedStories()),
        })),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_b',
          direction: 'down',
          targetStoryOptionId: 'opt_unknown',
        },
      );

      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'target story option not found' },
      });
      expect(updateStoryList).not.toHaveBeenCalled();
    });

    it('uses the freshly-fetched project fieldId, not the stale cached fieldId, when calling updateStoryList', async () => {
      const staleProject: Project = {
        ...projectWithOrderedStories(),
        story: {
          name: 'Story',
          fieldId: 'stale_field_id',
          databaseId: 1,
          stories: [
            { id: 'opt_a', name: 'Alpha', color: 'BLUE', description: '' },
            { id: 'opt_b', name: 'Beta', color: 'GREEN', description: '' },
            { id: 'opt_c', name: 'Gamma', color: 'RED', description: '' },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const freshProject: Project = {
        ...staleProject,
        story: {
          name: 'Story',
          fieldId: 'fresh_field_id',
          databaseId: 1,
          stories: [
            { id: 'opt_a', name: 'Alpha', color: 'BLUE', description: '' },
            { id: 'opt_b', name: 'Beta', color: 'GREEN', description: '' },
            { id: 'opt_c', name: 'Gamma', color: 'RED', description: '' },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const projectRepository =
        mock<Pick<ProjectRepository, 'updateStoryList' | 'getProject'>>();
      projectRepository.updateStoryList.mockResolvedValue([]);
      projectRepository.getProject.mockResolvedValue(freshProject);
      const response = await handleReorderStory(
        contextWithProjectRepository(() => projectRepository, staleProject),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_b',
          direction: 'up',
        },
      );
      expect(response.statusCode).toBe(200);
      const [calledProject] = projectRepository.updateStoryList.mock.calls[0];
      expect(calledProject.story?.fieldId).toBe('fresh_field_id');
    });

    it('calls invalidateProject with pjcode after successful reorder', async () => {
      const updateStoryList = jest.fn().mockResolvedValue([]);
      const getProject = jest
        .fn()
        .mockResolvedValue(projectWithOrderedStories());
      const invalidateProject = jest.fn();
      const response = await handleReorderStory(
        {
          ...contextWithProjectRepository(() => ({
            updateStoryList,
            getProject,
          })),
          invalidateProject,
        },
        {
          pjcode: 'acme',
          storyOptionId: 'opt_b',
          direction: 'up',
        },
      );
      expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
      expect(invalidateProject).toHaveBeenCalledWith('acme');
    });

    it('returns 400 when project does not have a story field', async () => {
      const projectWithoutStory = {
        ...projectWithOrderedStories(),
        story: null,
      };
      const updateStoryList = jest.fn().mockResolvedValue([]);
      const response = await handleReorderStory(
        contextWithProjectRepository(
          () => ({ updateStoryList, getProject: jest.fn() }),
          projectWithoutStory,
        ),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_b',
          direction: 'up',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'project does not have a story field' },
      });
    });

    it('passes the full story list including GRAY options to resolveProjectRepository updateStoryList', async () => {
      const projectWithGray = {
        ...projectWithOrderedStories(),
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          stories: [
            {
              id: 'opt_a',
              name: 'Alpha',
              color: 'BLUE' as const,
              description: '',
            },
            {
              id: 'opt_gray',
              name: 'Archived',
              color: 'GRAY' as const,
              description: '',
            },
            {
              id: 'opt_b',
              name: 'Beta',
              color: 'GREEN' as const,
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const updateStoryList = jest.fn().mockResolvedValue([]);
      const getProject = jest.fn().mockResolvedValue(projectWithGray);
      const response = await handleReorderStory(
        contextWithProjectRepository(
          () => ({ updateStoryList, getProject }),
          projectWithGray,
        ),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_b',
          direction: 'up',
        },
      );
      expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
      expect(updateStoryList).toHaveBeenCalledWith(
        expect.objectContaining({ id: projectWithGray.id }),
        [
          expect.objectContaining({ id: 'opt_a' }),
          expect.objectContaining({ id: 'opt_b' }),
          expect.objectContaining({ id: 'opt_gray' }),
        ],
      );
    });

    it('includes story options added server-side after cache was populated in the reordered list', async () => {
      const cachedProject = projectWithOrderedStories();
      const cachedStory = cachedProject.story;
      if (cachedStory === null) throw new Error('cachedStory must not be null');
      const serverFreshProject: Project = {
        ...cachedProject,
        story: {
          ...cachedStory,
          stories: [
            ...cachedStory.stories,
            {
              id: 'opt_server_only',
              name: 'Server only',
              color: 'PURPLE' as const,
              description: '',
            },
          ],
        },
      };
      const localUpdateStoryList = jest.fn().mockResolvedValue([]);
      const localGetProject = jest.fn().mockResolvedValue(serverFreshProject);
      const response = await handleReorderStory(
        contextWithProjectRepository(() => ({
          updateStoryList: localUpdateStoryList,
          getProject: localGetProject,
        })),
        { pjcode: 'acme', storyOptionId: 'opt_b', direction: 'up' },
      );
      expect(response.statusCode).toBe(200);
      expect(localUpdateStoryList).toHaveBeenCalledWith(expect.anything(), [
        { id: 'opt_b', name: 'Beta', color: 'GREEN', description: '' },
        { id: 'opt_a', name: 'Alpha', color: 'BLUE', description: '' },
        { id: 'opt_c', name: 'Gamma', color: 'RED', description: '' },
        {
          id: 'opt_server_only',
          name: 'Server only',
          color: 'PURPLE',
          description: '',
        },
      ]);
    });

    it('returns 400 when the target option is at a boundary in fresh data even though cached data allowed the move', async () => {
      const cachedProject = projectWithOrderedStories();
      const cachedStory = cachedProject.story;
      if (cachedStory === null) throw new Error('cachedStory must not be null');
      const freshProject: Project = {
        ...cachedProject,
        story: {
          ...cachedStory,
          stories: cachedStory.stories.filter((s) => s.id !== 'opt_a'),
        },
      };
      const localUpdateStoryList = jest.fn().mockResolvedValue([]);
      const response = await handleReorderStory(
        contextWithProjectRepository(() => ({
          updateStoryList: localUpdateStoryList,
          getProject: jest.fn().mockResolvedValue(freshProject),
        })),
        { pjcode: 'acme', storyOptionId: 'opt_b', direction: 'up' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'cannot move in that direction' },
      });
      expect(localUpdateStoryList).not.toHaveBeenCalled();
    });

    it('returns 400 when fresh data places the target at a boundary where it cannot move in the requested direction', async () => {
      const cachedProject = projectWithOrderedStories();
      const cachedStory = cachedProject.story;
      if (cachedStory === null) throw new Error('cachedStory must not be null');
      const freshProject: Project = {
        ...cachedProject,
        story: {
          ...cachedStory,
          stories: [
            {
              id: 'opt_b',
              name: 'Beta',
              color: 'GREEN' as const,
              description: '',
            },
            {
              id: 'opt_c',
              name: 'Gamma',
              color: 'RED' as const,
              description: '',
            },
          ],
        },
      };
      const updateStoryList = jest.fn().mockResolvedValue([]);
      const getProject = jest.fn().mockResolvedValue(freshProject);
      const response = await handleReorderStory(
        contextWithProjectRepository(() => ({ updateStoryList, getProject })),
        { pjcode: 'acme', storyOptionId: 'opt_b', direction: 'up' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'cannot move in that direction' },
      });
      expect(updateStoryList).not.toHaveBeenCalled();
    });

    it('returns 400 when the target option has been deleted server-side', async () => {
      const cachedProject = projectWithOrderedStories();
      const cachedStory = cachedProject.story;
      if (cachedStory === null) throw new Error('cachedStory must not be null');
      const freshProject: Project = {
        ...cachedProject,
        story: {
          ...cachedStory,
          stories: cachedStory.stories.filter((s) => s.id !== 'opt_b'),
        },
      };
      const localUpdateStoryList = jest.fn().mockResolvedValue([]);
      const response = await handleReorderStory(
        contextWithProjectRepository(() => ({
          updateStoryList: localUpdateStoryList,
          getProject: jest.fn().mockResolvedValue(freshProject),
        })),
        { pjcode: 'acme', storyOptionId: 'opt_b', direction: 'up' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'story option not found' },
      });
      expect(localUpdateStoryList).not.toHaveBeenCalled();
    });

    describe('storyOptionId existence in cached vs. freshly-fetched data (issue #2603)', () => {
      const buildStoryOption = (id: string) => ({
        id,
        name: `Story ${id}`,
        color: 'BLUE' as const,
        description: '',
      });

      const existenceCases: {
        name: string;
        cachedIds: string[];
        freshIds: string[];
        expectedStatusCode: number;
        expectReorderApplied: boolean;
      }[] = [
        {
          name: 'row 1: storyOptionId exists in both cached and fresh data -> succeeds',
          cachedIds: ['opt_x', 'opt_target', 'opt_y'],
          freshIds: ['opt_x', 'opt_target', 'opt_y'],
          expectedStatusCode: 200,
          expectReorderApplied: true,
        },
        {
          name: 'row 2: storyOptionId absent from cached data but present in fresh data (recently added/renamed story) -> succeeds',
          cachedIds: ['opt_x', 'opt_y'],
          freshIds: ['opt_x', 'opt_target', 'opt_y'],
          expectedStatusCode: 200,
          expectReorderApplied: true,
        },
        {
          name: 'row 3: storyOptionId present in cached data but absent from fresh data (recently deleted story) -> returns not-found error (already correct today)',
          cachedIds: ['opt_x', 'opt_target', 'opt_y'],
          freshIds: ['opt_x', 'opt_y'],
          expectedStatusCode: 400,
          expectReorderApplied: false,
        },
        {
          name: 'row 4: storyOptionId absent from both cached and fresh data -> returns not-found error',
          cachedIds: ['opt_x', 'opt_y'],
          freshIds: ['opt_x', 'opt_y'],
          expectedStatusCode: 400,
          expectReorderApplied: false,
        },
      ];

      it.each(existenceCases)(
        '$name',
        async ({
          cachedIds,
          freshIds,
          expectedStatusCode,
          expectReorderApplied,
        }) => {
          const cachedProject: Project = {
            ...project,
            story: {
              name: 'Story',
              fieldId: 'storyField',
              databaseId: 1,
              stories: cachedIds.map(buildStoryOption),
              workflowManagementStory: { id: 'wms', name: 'workflow' },
            },
          };
          const cachedStory = cachedProject.story;
          if (cachedStory === null)
            throw new Error('cachedStory must not be null');
          const freshProject: Project = {
            ...cachedProject,
            story: { ...cachedStory, stories: freshIds.map(buildStoryOption) },
          };
          const localUpdateStoryList = jest.fn().mockResolvedValue([]);
          const localGetProject = jest.fn().mockResolvedValue(freshProject);
          const response = await handleReorderStory(
            contextWithProjectRepository(
              () => ({
                updateStoryList: localUpdateStoryList,
                getProject: localGetProject,
              }),
              cachedProject,
            ),
            { pjcode: 'acme', storyOptionId: 'opt_target', direction: 'up' },
          );
          expect(response.statusCode).toBe(expectedStatusCode);
          if (expectReorderApplied) {
            expect(localUpdateStoryList).toHaveBeenCalledTimes(1);
          } else {
            expect(localUpdateStoryList).not.toHaveBeenCalled();
          }
        },
      );

      it('row 2b: storyOptionId absent from cached data but present in fresh data (recently added/renamed story), direction down -> succeeds', async () => {
        const cachedProject: Project = {
          ...project,
          story: {
            name: 'Story',
            fieldId: 'storyField',
            databaseId: 1,
            stories: ['opt_x', 'opt_y'].map(buildStoryOption),
            workflowManagementStory: { id: 'wms', name: 'workflow' },
          },
        };
        const cachedStory = cachedProject.story;
        if (cachedStory === null)
          throw new Error('cachedStory must not be null');
        const freshProject: Project = {
          ...cachedProject,
          story: {
            ...cachedStory,
            stories: ['opt_x', 'opt_target', 'opt_y'].map(buildStoryOption),
          },
        };
        const localUpdateStoryList = jest.fn().mockResolvedValue([]);
        const localGetProject = jest.fn().mockResolvedValue(freshProject);
        const response = await handleReorderStory(
          contextWithProjectRepository(
            () => ({
              updateStoryList: localUpdateStoryList,
              getProject: localGetProject,
            }),
            cachedProject,
          ),
          { pjcode: 'acme', storyOptionId: 'opt_target', direction: 'down' },
        );
        expect(response.statusCode).toBe(200);
        expect(localUpdateStoryList).toHaveBeenCalledTimes(1);
        expect(localUpdateStoryList).toHaveBeenCalledWith(expect.anything(), [
          expect.objectContaining({ id: 'opt_x' }),
          expect.objectContaining({ id: 'opt_y' }),
          expect.objectContaining({ id: 'opt_target' }),
        ]);
      });
    });

    describe('reorder boundary check uses the freshly-fetched list length (issue #2603)', () => {
      const buildStoryOption = (id: string) => ({
        id,
        name: `Story ${id}`,
        color: 'BLUE' as const,
        description: '',
      });

      it('row 5: fresh list is longer than cached list because a story was appended after the cache snapshot was taken -> the newly possible move succeeds', async () => {
        const cachedProject: Project = {
          ...project,
          story: {
            name: 'Story',
            fieldId: 'storyField',
            databaseId: 1,
            stories: ['opt_a', 'opt_b', 'opt_c'].map(buildStoryOption),
            workflowManagementStory: { id: 'wms', name: 'workflow' },
          },
        };
        const cachedStory = cachedProject.story;
        if (cachedStory === null)
          throw new Error('cachedStory must not be null');
        const freshProject: Project = {
          ...cachedProject,
          story: {
            ...cachedStory,
            stories: ['opt_a', 'opt_b', 'opt_c', 'opt_d'].map(buildStoryOption),
          },
        };
        const localUpdateStoryList = jest.fn().mockResolvedValue([]);
        const localGetProject = jest.fn().mockResolvedValue(freshProject);
        const response = await handleReorderStory(
          contextWithProjectRepository(
            () => ({
              updateStoryList: localUpdateStoryList,
              getProject: localGetProject,
            }),
            cachedProject,
          ),
          { pjcode: 'acme', storyOptionId: 'opt_c', direction: 'down' },
        );
        expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
        expect(localUpdateStoryList).toHaveBeenCalledWith(expect.anything(), [
          expect.objectContaining({ id: 'opt_a' }),
          expect.objectContaining({ id: 'opt_b' }),
          expect.objectContaining({ id: 'opt_d' }),
          expect.objectContaining({ id: 'opt_c' }),
        ]);
      });

      it('row 5b: fresh list is longer than cached list because a story was inserted before the cached window, direction up -> the newly possible move succeeds', async () => {
        const cachedProject: Project = {
          ...project,
          story: {
            name: 'Story',
            fieldId: 'storyField',
            databaseId: 1,
            stories: ['opt_a', 'opt_b', 'opt_c'].map(buildStoryOption),
            workflowManagementStory: { id: 'wms', name: 'workflow' },
          },
        };
        const cachedStory = cachedProject.story;
        if (cachedStory === null)
          throw new Error('cachedStory must not be null');
        const freshProject: Project = {
          ...cachedProject,
          story: {
            ...cachedStory,
            stories: ['opt_z', 'opt_a', 'opt_b', 'opt_c'].map(buildStoryOption),
          },
        };
        const localUpdateStoryList = jest.fn().mockResolvedValue([]);
        const localGetProject = jest.fn().mockResolvedValue(freshProject);
        const response = await handleReorderStory(
          contextWithProjectRepository(
            () => ({
              updateStoryList: localUpdateStoryList,
              getProject: localGetProject,
            }),
            cachedProject,
          ),
          { pjcode: 'acme', storyOptionId: 'opt_a', direction: 'up' },
        );
        expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
        expect(localUpdateStoryList).toHaveBeenCalledWith(expect.anything(), [
          expect.objectContaining({ id: 'opt_a' }),
          expect.objectContaining({ id: 'opt_z' }),
          expect.objectContaining({ id: 'opt_b' }),
          expect.objectContaining({ id: 'opt_c' }),
        ]);
      });

      it('row 6: fresh and cached list lengths are unchanged -> the existing boundary rejection is unaffected', async () => {
        const cachedProject: Project = {
          ...project,
          story: {
            name: 'Story',
            fieldId: 'storyField',
            databaseId: 1,
            stories: ['opt_a', 'opt_b', 'opt_c'].map(buildStoryOption),
            workflowManagementStory: { id: 'wms', name: 'workflow' },
          },
        };
        const cachedStory = cachedProject.story;
        if (cachedStory === null)
          throw new Error('cachedStory must not be null');
        const freshProject: Project = {
          ...cachedProject,
          story: {
            ...cachedStory,
            stories: ['opt_a', 'opt_b', 'opt_c'].map(buildStoryOption),
          },
        };
        const localUpdateStoryList = jest.fn().mockResolvedValue([]);
        const localGetProject = jest.fn().mockResolvedValue(freshProject);
        const response = await handleReorderStory(
          contextWithProjectRepository(
            () => ({
              updateStoryList: localUpdateStoryList,
              getProject: localGetProject,
            }),
            cachedProject,
          ),
          { pjcode: 'acme', storyOptionId: 'opt_c', direction: 'down' },
        );
        expect(response).toEqual({
          statusCode: 400,
          body: { error: 'cannot move in that direction' },
        });
        expect(localUpdateStoryList).not.toHaveBeenCalled();
      });

      it('row 6b: fresh and cached list lengths are unchanged, direction up -> the existing boundary rejection is unaffected', async () => {
        const cachedProject: Project = {
          ...project,
          story: {
            name: 'Story',
            fieldId: 'storyField',
            databaseId: 1,
            stories: ['opt_a', 'opt_b', 'opt_c'].map(buildStoryOption),
            workflowManagementStory: { id: 'wms', name: 'workflow' },
          },
        };
        const cachedStory = cachedProject.story;
        if (cachedStory === null)
          throw new Error('cachedStory must not be null');
        const freshProject: Project = {
          ...cachedProject,
          story: {
            ...cachedStory,
            stories: ['opt_a', 'opt_b', 'opt_c'].map(buildStoryOption),
          },
        };
        const localUpdateStoryList = jest.fn().mockResolvedValue([]);
        const localGetProject = jest.fn().mockResolvedValue(freshProject);
        const response = await handleReorderStory(
          contextWithProjectRepository(
            () => ({
              updateStoryList: localUpdateStoryList,
              getProject: localGetProject,
            }),
            cachedProject,
          ),
          { pjcode: 'acme', storyOptionId: 'opt_a', direction: 'up' },
        );
        expect(response).toEqual({
          statusCode: 400,
          body: { error: 'cannot move in that direction' },
        });
        expect(localUpdateStoryList).not.toHaveBeenCalled();
      });
    });

    describe('fresh project fetch fallback to the cached story list (issue #2619)', () => {
      it('writes nothing and returns 502 when the fresh project fetch does not succeed', async () => {
        const cachedProject = projectWithOrderedStories();
        const localUpdateStoryList = jest.fn().mockResolvedValue([]);
        const localGetProject = jest.fn().mockResolvedValue(null);
        const response = await handleReorderStory(
          contextWithProjectRepository(
            () => ({
              updateStoryList: localUpdateStoryList,
              getProject: localGetProject,
            }),
            cachedProject,
          ),
          { pjcode: 'acme', storyOptionId: 'opt_b', direction: 'up' },
        );
        expect(response.statusCode).toBe(502);
        expect(localUpdateStoryList).not.toHaveBeenCalled();
      });
    });
  });

  describe('handleStoryAdd', () => {
    const buildProjectWithStories = (): Project => ({
      ...project,
      url: 'https://github.com/orgs/acme-labs/projects/1',
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_first',
            name: 'First story',
            color: 'BLUE',
            description: '',
          },
          {
            id: 'opt_second',
            name: 'Second story',
            color: 'GREEN',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    });

    const updateStoryList = jest.fn();
    const getProject = jest.fn();
    const projectRepositoryResolver = jest.fn(() => ({
      updateStoryList,
      getProject,
    }));

    const addStoryContext = (p: Project): ConsoleOperationContext => ({
      ...contextForProject(p),
      resolveProjectRepository: projectRepositoryResolver,
    });

    beforeEach(() => {
      updateStoryList.mockClear();
      getProject.mockClear();
      updateStoryList.mockResolvedValue([]);
      getProject.mockResolvedValue(buildProjectWithStories());
      projectRepositoryResolver.mockReturnValue({
        updateStoryList,
        getProject,
      });
    });

    it('inserts the new story at index 1 and calls updateStoryList', async () => {
      const p = buildProjectWithStories();
      const response = await handleStoryAdd(addStoryContext(p), {
        pjcode: 'acme',
        storyName: 'Brand new story',
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ ok: true, stories: [] });
      expect(updateStoryList).toHaveBeenCalledWith(p, [
        {
          id: 'opt_first',
          name: 'First story',
          color: 'BLUE',
          description: '',
        },
        { id: null, name: 'Brand new story', color: 'RED', description: '' },
        {
          id: 'opt_second',
          name: 'Second story',
          color: 'GREEN',
          description: '',
        },
      ]);
    });

    it('uses RED when color is omitted', async () => {
      const p = buildProjectWithStories();
      const response = await handleStoryAdd(addStoryContext(p), {
        pjcode: 'acme',
        storyName: 'Default color story',
      });

      expect(response.statusCode).toBe(200);
      expect(updateStoryList).toHaveBeenCalledTimes(1);
      expect(updateStoryList).toHaveBeenCalledWith(
        expect.anything(),

        expect.arrayContaining([
          expect.objectContaining({
            name: 'Default color story',
            color: 'RED',
          }),
        ]),
      );
    });

    it('places a BLUE story before the existing BLUE option', async () => {
      const base = buildProjectWithStories();
      const baseStory = base.story;
      if (baseStory === null) {
        throw new Error('fixture must carry a story field');
      }
      const stories: FieldOption[] = [
        { id: 'regular', name: 'No story', color: 'GRAY', description: '' },
        { id: 'red', name: 'Red story', color: 'RED', description: '' },
        {
          id: 'yellow',
          name: 'Yellow story',
          color: 'YELLOW',
          description: '',
        },
        { id: 'blue', name: 'Blue story', color: 'BLUE', description: '' },
        { id: 'gray', name: 'Gray story', color: 'GRAY', description: '' },
      ];
      const p: Project = { ...base, story: { ...baseStory, stories } };
      const savedStories = [
        ...stories.slice(0, 3),
        { id: null, name: 'New blue story', color: 'BLUE', description: '' },
        ...stories.slice(3),
      ];
      getProject.mockResolvedValue(p);
      updateStoryList.mockResolvedValue(savedStories);

      const response = await handleStoryAdd(addStoryContext(p), {
        pjcode: 'acme',
        storyName: 'New blue story',
        color: 'BLUE',
      });

      expect(response.statusCode).toBe(200);
      expect(updateStoryList).toHaveBeenCalledWith(p, savedStories);
      expect(response.body).toEqual({ ok: true, stories: savedStories });
    });

    it.each([
      'RED',
      'YELLOW',
      'BLUE',
      'GREEN',
      'ORANGE',
      'PINK',
      'PURPLE',
      'GRAY',
    ] as const)('accepts color %s', async (color) => {
      const response = await handleStoryAdd(
        addStoryContext(buildProjectWithStories()),
        {
          pjcode: 'acme',
          storyName: `${color} story`,
          color,
        },
      );

      expect(response.statusCode).toBe(200);
      expect(updateStoryList).toHaveBeenCalledTimes(1);
      expect(updateStoryList).toHaveBeenCalledWith(
        expect.anything(),

        expect.arrayContaining([expect.objectContaining({ color })]),
      );
    });

    it.each(['red', 'WHITE', '', null, 1, ['BLUE']])(
      'rejects invalid color %p',
      async (color) => {
        const response = await handleStoryAdd(
          addStoryContext(buildProjectWithStories()),
          {
            pjcode: 'acme',
            storyName: 'Invalid color story',
            color,
          },
        );

        expect(response.statusCode).toBe(400);
        expect(updateStoryList).not.toHaveBeenCalled();
      },
    );

    it('inserts the new story as the only entry when the story list is empty', async () => {
      const emptyStoryProject: Project = {
        ...buildProjectWithStories(),
        story: {
          name: 'Story',
          fieldId: 'storyField',
          databaseId: 1,
          stories: [],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      getProject.mockResolvedValue(emptyStoryProject);
      const response = await handleStoryAdd(
        addStoryContext(emptyStoryProject),
        {
          pjcode: 'acme',
          storyName: 'First ever story',
        },
      );
      expect(response.statusCode).toBe(200);
      expect(updateStoryList).toHaveBeenCalledWith(emptyStoryProject, [
        { id: null, name: 'First ever story', color: 'RED', description: '' },
      ]);
    });

    it('resolves the project repository using the project url', async () => {
      const p = buildProjectWithStories();
      await handleStoryAdd(addStoryContext(p), {
        pjcode: 'acme',
        storyName: 'Any story',
      });
      expect(projectRepositoryResolver).toHaveBeenCalledWith(p.url);
    });

    it('uses the freshly-fetched project fieldId, not the stale cached fieldId, when calling updateStoryList', async () => {
      const staleProject: Project = {
        ...buildProjectWithStories(),
        story: {
          name: 'Story',
          fieldId: 'stale_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_first',
              name: 'First story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_second',
              name: 'Second story',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const freshProject: Project = {
        ...staleProject,
        story: {
          name: 'Story',
          fieldId: 'fresh_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_first',
              name: 'First story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_second',
              name: 'Second story',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const projectRepository =
        mock<Pick<ProjectRepository, 'updateStoryList' | 'getProject'>>();
      projectRepository.updateStoryList.mockResolvedValue([]);
      projectRepository.getProject.mockResolvedValue(freshProject);
      const response = await handleStoryAdd(
        {
          ...addStoryContext(staleProject),
          resolveProjectRepository: () => projectRepository,
        },
        {
          pjcode: 'acme',
          storyName: 'Brand new story',
        },
      );
      expect(response.statusCode).toBe(200);
      const [calledProject] = projectRepository.updateStoryList.mock.calls[0];
      expect(calledProject.story?.fieldId).toBe('fresh_field_id');
    });

    it('returns 502 when resolveProjectRepository is null', async () => {
      const response = await handleStoryAdd(
        {
          ...contextForProject(buildProjectWithStories()),
          resolveProjectRepository: null,
        },
        { pjcode: 'acme', storyName: 'Any story' },
      );
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'project repository is not configured' },
      });
    });

    it('rejects when storyName is missing', async () => {
      const response = await handleStoryAdd(
        addStoryContext(buildProjectWithStories()),
        {
          pjcode: 'acme',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'storyName is required' },
      });
    });

    it('rejects when pjcode is not configured', async () => {
      const response = await handleStoryAdd(
        addStoryContext(buildProjectWithStories()),
        {
          pjcode: 'unknown',
          storyName: 'Any story',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'no project configured for pjcode "unknown"' },
      });
    });

    it('rejects when the project has no story field', async () => {
      const projectWithoutStory: Project = {
        ...buildProjectWithStories(),
        story: null,
      };
      const response = await handleStoryAdd(
        addStoryContext(projectWithoutStory),
        {
          pjcode: 'acme',
          storyName: 'Any story',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'project does not have a story field' },
      });
    });

    it('invalidates the project cache after each successful add so consecutive adds both survive', async () => {
      const p = buildProjectWithStories();
      const pStory = p.story;
      if (pStory === null) {
        throw new Error('buildProjectWithStories must return a non-null story');
      }

      const projectAfterFirstAdd: Project = {
        ...p,
        story: {
          ...pStory,
          stories: [
            pStory.stories[0],
            { id: 'opt_x', name: 'Story X', color: 'RED', description: '' },
            ...pStory.stories.slice(1),
          ],
        },
      };

      let invalidateCalled = false;
      const invalidateProject = jest.fn((_pjcode: string) => {
        invalidateCalled = true;
      });

      const resolveProject = jest.fn(async (pjcode: string) => {
        if (pjcode !== 'acme') return null;
        return { pjcode, project: invalidateCalled ? projectAfterFirstAdd : p };
      });

      const consecutiveUpdateStoryList = jest.fn().mockResolvedValue([]);
      const consecutiveGetProject = jest.fn(async () => {
        return invalidateCalled ? projectAfterFirstAdd : p;
      });
      const consecutiveContext: ConsoleOperationContext = {
        resolveIssueRepository: () => issueRepository,
        resolveProject,
        isPjcodeConfigured: (pjcode: string) => pjcode === 'acme',
        isRepositoryConfigured: () => true,
        consoleDataOutputDir: baseDir,
        issueAttachmentRepository: null,
        resolveProjectRepository: jest.fn(() => ({
          updateStoryList: consecutiveUpdateStoryList,
          getProject: consecutiveGetProject,
        })),
        invalidateProject,
        updateProjectCacheEntry: null,
        patchItemIntoQueuedTab: null,
        resolveWorkflowProjectBinding: null,
        workflowRepositoryNameWithOwner: null,
      };

      await handleStoryAdd(consecutiveContext, {
        pjcode: 'acme',
        storyName: 'Story X',
      });
      await handleStoryAdd(consecutiveContext, {
        pjcode: 'acme',
        storyName: 'Story Y',
      });

      expect(invalidateProject).toHaveBeenCalledTimes(2);
      expect(invalidateProject).toHaveBeenCalledWith('acme');
      expect(consecutiveUpdateStoryList).toHaveBeenNthCalledWith(
        2,
        expect.anything(),
        expect.arrayContaining([
          expect.objectContaining({ name: 'Story X' }),
          expect.objectContaining({ name: 'Story Y' }),
        ]),
      );
    });

    it('includes story options added server-side after cache was populated when adding a story', async () => {
      const cachedProject = buildProjectWithStories();
      const cachedStory = cachedProject.story;
      if (cachedStory === null) throw new Error('cachedStory must not be null');
      const serverFreshProject: Project = {
        ...cachedProject,
        story: {
          ...cachedStory,
          stories: [
            ...cachedStory.stories,
            {
              id: 'opt_server_only',
              name: 'Server only story',
              color: 'PURPLE' as const,
              description: '',
            },
          ],
        },
      };
      const localUpdateStoryList = jest.fn().mockResolvedValue([]);
      const localGetProject = jest.fn().mockResolvedValue(serverFreshProject);
      const ctx: ConsoleOperationContext = {
        ...addStoryContext(cachedProject),
        resolveProjectRepository: () => ({
          updateStoryList: localUpdateStoryList,
          getProject: localGetProject,
        }),
      };
      await handleStoryAdd(ctx, { pjcode: 'acme', storyName: 'New story' });
      expect(localUpdateStoryList).toHaveBeenCalledWith(
        expect.anything(),
        expect.arrayContaining([
          expect.objectContaining({ id: 'opt_server_only' }),
          expect.objectContaining({ name: 'New story' }),
        ]),
      );
    });

    it('includes the FieldOption[] returned by updateStoryList in the response body as stories', async () => {
      const savedStories = [
        {
          id: 'opt_first',
          name: 'First story',
          color: 'BLUE' as const,
          description: '',
        },
        {
          id: 'opt_new',
          name: 'Brand new story',
          color: 'RED' as const,
          description: '',
        },
        {
          id: 'opt_second',
          name: 'Second story',
          color: 'GREEN' as const,
          description: '',
        },
      ];
      const p = buildProjectWithStories();
      const localUpdateStoryList = jest.fn().mockResolvedValue(savedStories);
      const ctx: ConsoleOperationContext = {
        ...addStoryContext(p),
        resolveProjectRepository: () => ({
          updateStoryList: localUpdateStoryList,
          getProject: jest.fn().mockResolvedValue(p),
        }),
      };
      const response = await handleStoryAdd(ctx, {
        pjcode: 'acme',
        storyName: 'Brand new story',
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ ok: true, stories: savedStories });
    });
  });

  describe('handleStoryColor', () => {
    const projectWithStory = (): Project => ({
      ...project,
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_blue',
            name: 'Portal redesign',
            color: 'BLUE',
            description: '',
          },
          {
            id: 'opt_green',
            name: 'Move to Okinawa',
            color: 'GREEN',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    });

    beforeEach(() => {
      issueRepository.updateStoryOptionColor.mockResolvedValue(undefined);
    });

    it.each([
      'Owner/a/issues/1/../../../../Other/Repo',
      'a/b/c',
      '/b',
      'a/',
      'a b/c',
      'a/b?x',
      '',
    ])(
      'returns 400 and does not update GitHub for malformed nameWithOwner %s',
      async (nameWithOwner) => {
        const storyProject = projectWithStory();
        const getProject = jest.fn().mockResolvedValue(storyProject);
        const response = await handleStoryColor(
          {
            ...contextForProject(storyProject),
            resolveProjectRepository: () => ({
              updateStoryList: jest.fn(),
              getProject,
            }),
          },
          {
            pjcode: 'acme',
            storyOptionId: 'opt_blue',
            newColor: 'RED',
            nameWithOwner,
          },
        );

        expect(response.statusCode).toBe(400);
        expect(getProject).not.toHaveBeenCalled();
        expect(issueRepository.updateStoryOptionColor).not.toHaveBeenCalled();
      },
    );

    it('returns 502 when resolveProjectRepository is null', async () => {
      const response = await handleStoryColor(
        contextForProject(projectWithStory()),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_blue',
          newColor: 'RED',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'project repository is not configured' },
      });
    });

    it('calls updateStoryOptionColor with the correct project, storyOptionId, and newColor', async () => {
      const storyProject = projectWithStory();
      const response = await handleStoryColor(
        {
          ...contextForProject(storyProject),
          resolveProjectRepository: () => ({
            updateStoryList: jest.fn().mockResolvedValue([]),
            getProject: jest.fn().mockResolvedValue(storyProject),
          }),
        },
        {
          pjcode: 'acme',
          storyOptionId: 'opt_blue',
          newColor: 'RED',
          nameWithOwner: 'acme-labs/portal',
        },
      );

      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStoryOptionColor).toHaveBeenCalledWith(
        expect.objectContaining({ story: storyProject.story }),
        'opt_blue',
        'RED',
      );
    });

    it('uses the freshly-fetched project fieldId, not the stale cached fieldId, when calling updateStoryOptionColor', async () => {
      const staleProject: Project = {
        ...projectWithStory(),
        story: {
          name: 'Story',
          fieldId: 'stale_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_blue',
              name: 'Portal redesign',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_green',
              name: 'Move to Okinawa',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const freshProject: Project = {
        ...staleProject,
        story: {
          name: 'Story',
          fieldId: 'fresh_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_blue',
              name: 'Portal redesign',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_green',
              name: 'Move to Okinawa',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const response = await handleStoryColor(
        {
          ...contextForProject(staleProject),
          resolveProjectRepository: () => ({
            updateStoryList: jest.fn().mockResolvedValue([]),
            getProject: jest.fn().mockResolvedValue(freshProject),
          }),
        },
        {
          pjcode: 'acme',
          storyOptionId: 'opt_blue',
          newColor: 'RED',
          nameWithOwner: 'acme-labs/portal',
        },
      );

      expect(response.statusCode).toBe(200);
      const [colorCalledProject, colorCalledOptionId, colorCalledColor] =
        issueRepository.updateStoryOptionColor.mock.calls[0];
      expect(colorCalledProject.story?.fieldId).toBe('fresh_field_id');
      expect(colorCalledOptionId).toBe('opt_blue');
      expect(colorCalledColor).toBe('RED');
    });

    it('resolves the issue repository from a proxy url of the target repo', async () => {
      const storyProject = projectWithStory();
      const resolvedUrls: string[] = [];
      const recordingContext: ConsoleOperationContext = {
        ...contextForProject(storyProject),
        resolveProjectRepository: () => ({
          updateStoryList: jest.fn().mockResolvedValue([]),
          getProject: jest.fn().mockResolvedValue(storyProject),
        }),
        resolveIssueRepository: (url: string) => {
          resolvedUrls.push(url);
          return issueRepository;
        },
      };

      await handleStoryColor(recordingContext, {
        pjcode: 'acme',
        storyOptionId: 'opt_blue',
        newColor: 'GREEN',
        nameWithOwner: 'acme-labs/portal',
      });

      expect(resolvedUrls).toContain(
        'https://github.com/acme-labs/portal/issues/0',
      );
    });

    it('rejects when storyOptionId is missing', async () => {
      const response = await handleStoryColor(
        contextForProject(projectWithStory()),
        {
          pjcode: 'acme',
          newColor: 'RED',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'storyOptionId is required' },
      });
    });

    it('rejects when newColor is not a valid ConsoleColor', async () => {
      const response = await handleStoryColor(
        contextForProject(projectWithStory()),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_blue',
          newColor: 'MAGENTA',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: {
          error:
            'newColor must be one of GRAY, BLUE, GREEN, YELLOW, ORANGE, RED, PINK, PURPLE',
        },
      });
    });

    it('rejects when nameWithOwner is missing', async () => {
      const response = await handleStoryColor(
        contextForProject(projectWithStory()),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_blue',
          newColor: 'RED',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'nameWithOwner is required' },
      });
    });

    it('rejects when the project has no story field', async () => {
      const projectWithoutStory: Project = { ...project, story: null };

      const response = await handleStoryColor(
        contextForProject(projectWithoutStory),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_blue',
          newColor: 'RED',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'project does not have a story field' },
      });
    });

    it('rejects when storyOptionId is not found in project.story.stories', async () => {
      const response = await handleStoryColor(
        contextForProject(projectWithStory()),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_nonexistent',
          newColor: 'RED',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'story option "opt_nonexistent" not found in project' },
      });
      expect(issueRepository.updateStoryOptionColor).not.toHaveBeenCalled();
    });

    it('calls updateProjectCacheEntry with the updated project after a successful color change', async () => {
      const storyProject = projectWithStory();
      const updatedEntries: { pjcode: string; project: Project }[] = [];
      const contextWithCache: ConsoleOperationContext = {
        ...contextForProject(storyProject),
        resolveProjectRepository: () => ({
          updateStoryList: jest.fn().mockResolvedValue([]),
          getProject: jest.fn().mockResolvedValue(storyProject),
        }),
        updateProjectCacheEntry: (pjcode, updatedProject) => {
          updatedEntries.push({ pjcode, project: updatedProject });
        },
      };

      await handleStoryColor(contextWithCache, {
        pjcode: 'acme',
        storyOptionId: 'opt_blue',
        newColor: 'RED',
        nameWithOwner: 'acme-labs/portal',
      });

      expect(updatedEntries).toHaveLength(1);
      expect(updatedEntries[0].pjcode).toBe('acme');
      expect(updatedEntries[0].project.story?.stories).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'opt_blue', color: 'RED' }),
          expect.objectContaining({ id: 'opt_green', color: 'GREEN' }),
        ]),
      );
    });

    it('does not call updateProjectCacheEntry when updateProjectCacheEntry is null', async () => {
      const storyProject = projectWithStory();
      const response = await handleStoryColor(
        {
          ...contextForProject(storyProject),
          resolveProjectRepository: () => ({
            updateStoryList: jest.fn().mockResolvedValue([]),
            getProject: jest.fn().mockResolvedValue(storyProject),
          }),
        },
        {
          pjcode: 'acme',
          storyOptionId: 'opt_blue',
          newColor: 'RED',
          nameWithOwner: 'acme-labs/portal',
        },
      );
      expect(response.statusCode).toBe(200);
    });

    it('includes story options added server-side after cache was populated when changing a color', async () => {
      const cachedProject = projectWithStory();
      const cachedStory = cachedProject.story;
      if (cachedStory === null) throw new Error('cachedStory must not be null');
      const serverFreshProject: Project = {
        ...cachedProject,
        story: {
          ...cachedStory,
          stories: [
            ...cachedStory.stories,
            {
              id: 'opt_server_only',
              name: 'Server only story',
              color: 'PURPLE' as const,
              description: '',
            },
          ],
        },
      };
      const localGetProject = jest.fn().mockResolvedValue(serverFreshProject);
      const ctx: ConsoleOperationContext = {
        ...contextForProject(cachedProject),
        resolveProjectRepository: () => ({
          updateStoryList: jest.fn().mockResolvedValue([]),
          getProject: localGetProject,
        }),
      };
      await handleStoryColor(ctx, {
        pjcode: 'acme',
        storyOptionId: 'opt_blue',
        newColor: 'RED',
        nameWithOwner: 'acme-labs/portal',
      });
      const [projectArg] = issueRepository.updateStoryOptionColor.mock.calls[0];
      expect(
        projectArg.story.stories.find(
          (s: { id: string }) => s.id === 'opt_server_only',
        ),
      ).toBeDefined();
    });

    describe('project data written to the cache after a color change (issue #2619)', () => {
      it('writes the complete freshly-fetched project data to the cache when the fresh project fetch succeeds, not the cached project combined with only the refreshed story list', async () => {
        const cachedProject: Project = {
          ...projectWithStory(),
          name: 'Cached Project Name',
        };
        const freshProject: Project = {
          ...cachedProject,
          name: 'Fresh Project Name From Server',
        };
        const updatedEntries: { pjcode: string; project: Project }[] = [];
        const ctx: ConsoleOperationContext = {
          ...contextForProject(cachedProject),
          resolveProjectRepository: () => ({
            updateStoryList: jest.fn().mockResolvedValue([]),
            getProject: jest.fn().mockResolvedValue(freshProject),
          }),
          updateProjectCacheEntry: (pjcode, updatedProject) => {
            updatedEntries.push({ pjcode, project: updatedProject });
          },
        };

        const response = await handleStoryColor(ctx, {
          pjcode: 'acme',
          storyOptionId: 'opt_blue',
          newColor: 'RED',
          nameWithOwner: 'acme-labs/portal',
        });

        expect(response.statusCode).toBe(200);
        expect(updatedEntries).toHaveLength(1);
        expect(updatedEntries[0].project.name).toBe(
          'Fresh Project Name From Server',
        );
      });

      it('writes nothing and returns 502 when the fresh project fetch does not succeed', async () => {
        const cachedProject: Project = {
          ...projectWithStory(),
          name: 'Cached Project Name',
        };
        const updatedEntries: { pjcode: string; project: Project }[] = [];
        issueRepository.updateStoryOptionColor.mockClear();
        const ctx: ConsoleOperationContext = {
          ...contextForProject(cachedProject),
          resolveProjectRepository: () => ({
            updateStoryList: jest.fn().mockResolvedValue([]),
            getProject: jest.fn().mockResolvedValue(null),
          }),
          updateProjectCacheEntry: (pjcode, updatedProject) => {
            updatedEntries.push({ pjcode, project: updatedProject });
          },
        };

        const response = await handleStoryColor(ctx, {
          pjcode: 'acme',
          storyOptionId: 'opt_blue',
          newColor: 'RED',
          nameWithOwner: 'acme-labs/portal',
        });

        expect(response.statusCode).toBe(502);
        expect(issueRepository.updateStoryOptionColor).not.toHaveBeenCalled();
        expect(updatedEntries).toHaveLength(0);
      });
    });

    describe('storyOptionId existence in cached vs. freshly-fetched data (issue #2603)', () => {
      const buildStoryOption = (id: string) => ({
        id,
        name: `Story ${id}`,
        color: 'BLUE' as const,
        description: '',
      });

      const existenceCases: {
        name: string;
        cachedIds: string[];
        freshIds: string[];
        expectedStatusCode: number;
        expectColorChangeApplied: boolean;
      }[] = [
        {
          name: 'row 1: storyOptionId exists in both cached and fresh data -> succeeds',
          cachedIds: ['opt_other', 'opt_target'],
          freshIds: ['opt_other', 'opt_target'],
          expectedStatusCode: 200,
          expectColorChangeApplied: true,
        },
        {
          name: 'row 2: storyOptionId absent from cached data but present in fresh data (recently added/renamed story) -> succeeds',
          cachedIds: ['opt_other'],
          freshIds: ['opt_other', 'opt_target'],
          expectedStatusCode: 200,
          expectColorChangeApplied: true,
        },
        {
          name: 'row 3: storyOptionId present in cached data but absent from fresh data (recently deleted story) -> returns not-found error and does not change the color',
          cachedIds: ['opt_other', 'opt_target'],
          freshIds: ['opt_other'],
          expectedStatusCode: 400,
          expectColorChangeApplied: false,
        },
        {
          name: 'row 4: storyOptionId absent from both cached and fresh data -> returns not-found error',
          cachedIds: ['opt_other'],
          freshIds: ['opt_other'],
          expectedStatusCode: 400,
          expectColorChangeApplied: false,
        },
      ];

      it.each(existenceCases)(
        '$name',
        async ({
          cachedIds,
          freshIds,
          expectedStatusCode,
          expectColorChangeApplied,
        }) => {
          const cachedProject: Project = {
            ...project,
            story: {
              name: 'Story',
              fieldId: 'storyField',
              databaseId: 1,
              stories: cachedIds.map(buildStoryOption),
              workflowManagementStory: { id: 'wms', name: 'workflow' },
            },
          };
          const cachedStory = cachedProject.story;
          if (cachedStory === null)
            throw new Error('cachedStory must not be null');
          const freshProject: Project = {
            ...cachedProject,
            story: { ...cachedStory, stories: freshIds.map(buildStoryOption) },
          };
          const getProject = jest.fn().mockResolvedValue(freshProject);
          const response = await handleStoryColor(
            {
              ...contextForProject(cachedProject),
              resolveProjectRepository: () => ({
                updateStoryList: jest.fn().mockResolvedValue([]),
                getProject,
              }),
            },
            {
              pjcode: 'acme',
              storyOptionId: 'opt_target',
              newColor: 'RED',
              nameWithOwner: 'acme-labs/portal',
            },
          );
          expect(response.statusCode).toBe(expectedStatusCode);
          if (expectColorChangeApplied) {
            expect(
              issueRepository.updateStoryOptionColor,
            ).toHaveBeenCalledTimes(1);
            const [calledProject, calledStoryOptionId, calledColor] =
              issueRepository.updateStoryOptionColor.mock.calls[0];
            expect(calledStoryOptionId).toBe('opt_target');
            expect(calledColor).toBe('RED');
            expect(
              calledProject.story.stories.some((s) => s.id === 'opt_target'),
            ).toBe(true);
          } else {
            expect(
              issueRepository.updateStoryOptionColor,
            ).not.toHaveBeenCalled();
          }
        },
      );
    });
  });

  describe('handleDeleteAllComments', () => {
    it('deletes all comments for the given issue url and returns 200', async () => {
      issueRepository.deleteAllCommentsByUrl.mockResolvedValue(undefined);
      const response = await handleDeleteAllComments(context, {
        issueUrl: 'https://github.com/o/r/issues/1',
      });
      expect(issueRepository.deleteAllCommentsByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/1',
      );
      expect(response.statusCode).toBe(200);
    });

    it('returns 400 when issueUrl is missing', async () => {
      const response = await handleDeleteAllComments(context, {});
      expect(response.statusCode).toBe(400);
    });

    it('propagates an error from deleteAllCommentsByUrl (resulting in 502 from webServer)', async () => {
      issueRepository.deleteAllCommentsByUrl.mockRejectedValue(
        new Error('API failure'),
      );
      await expect(
        handleDeleteAllComments(context, {
          issueUrl: 'https://github.com/o/r/issues/1',
        }),
      ).rejects.toThrow('API failure');
    });
  });

  describe('handleSetDependedIssueUrl', () => {
    const projectWithDependedField = (): Project => ({
      ...project,
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL',
        fieldId: 'dependedField',
      },
    });

    it.each([
      { name: 'set', replaceExisting: false },
      { name: 'replace', replaceExisting: true },
    ])(
      'keeps the repository configuration guard active for $name with elapsed timing',
      async ({ replaceExisting }) => {
        const guardedContext = {
          ...contextForProject(projectWithDependedField()),
          isRepositoryConfigured: () => false,
        };
        const response = await handleSetDependedIssueUrl(guardedContext, {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: 'https://github.com/o/r/issues/2',
          replaceExisting,
          openedToActionMs: 192_000,
          elapsedAction: 'set_depended_issue_url',
          elapsedValue: 'https://github.com/o/r/issues/2',
        });
        expect(response.statusCode).toBe(403);
        expect(response.body).toEqual({
          error: 'repository "o/r" is not configured for a console project',
        });
        expect(issueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
        expect(
          issueRepository.replaceDependedIssueUrlField,
        ).not.toHaveBeenCalled();
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      },
    );

    it.each([
      { name: 'set', replaceExisting: false },
      { name: 'replace', replaceExisting: true },
    ])(
      'rejects a mismatched project item for $name with elapsed timing',
      async ({ replaceExisting }) => {
        const boundProject = projectWithDependedField();
        issueRepository.getAllIssues.mockResolvedValueOnce({
          issues: [
            {
              ...issue,
              itemId: 'PVTI_other',
              url: 'https://github.com/o/r/issues/1',
              isPr: false,
            },
            {
              ...issue,
              itemId: 'PVTI_mismatch',
              url: 'https://github.com/o/r/issues/1',
              isPr: false,
            },
          ],
          project: boundProject,
          cacheUsed: false,
        });
        const response = await handleSetDependedIssueUrl(
          contextForProject(boundProject),
          {
            pjcode: 'acme',
            issueUrl: 'https://github.com/o/r/issues/99',
            projectItemId: 'PVTI_mismatch',
            dependedIssueUrl: 'https://github.com/o/r/issues/2',
            replaceExisting,
            openedToActionMs: 192_000,
            elapsedAction: 'set_depended_issue_url',
            elapsedValue: 'https://github.com/o/r/issues/2',
          },
        );
        expect(response.statusCode).toBe(403);
        expect(issueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
        expect(
          issueRepository.replaceDependedIssueUrlField,
        ).not.toHaveBeenCalled();
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      },
    );

    it('sets the depended issue URL and returns 200', async () => {
      issueRepository.setDependedIssueUrl.mockResolvedValue(undefined);
      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/HiromiShikata/r/issues/1',
          dependedIssueUrl: 'https://github.com/o/r/issues/2',
          openedToActionMs: 192_000,
          elapsedAction: 'set_depended_issue_url',
          elapsedValue: 'https://github.com/o/r/issues/2',
        },
      );
      expect(issueRepository.setDependedIssueUrl).toHaveBeenCalledWith(
        'https://github.com/HiromiShikata/r/issues/1',
        projectWithDependedField(),
        'https://github.com/o/r/issues/2',
      );
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/HiromiShikata/r/issues/1',
        formatConsoleElapsedTimeLine({
          openedToActionMs: 192_000,
          action: 'set_depended_issue_url',
          value: 'https://github.com/o/r/issues/2',
        }),
      );
      expect(response.statusCode).toBe(200);
    });

    it('returns 400 when issueUrl is missing', async () => {
      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        { pjcode: 'acme', dependedIssueUrl: 'https://github.com/o/r/issues/2' },
      );
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when dependedIssueUrl is missing', async () => {
      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        { pjcode: 'acme', issueUrl: 'https://github.com/o/r/issues/1' },
      );
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when pjcode is missing', async () => {
      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: 'https://github.com/o/r/issues/2',
        },
      );
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when project does not have dependedIssueUrlSeparatedByComma configured', async () => {
      const response = await handleSetDependedIssueUrl(
        contextForProject({
          ...project,
          dependedIssueUrlSeparatedByComma: null,
        }),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: 'https://github.com/o/r/issues/2',
        },
      );
      expect(response.statusCode).toBe(400);
    });

    it('propagates an error from setDependedIssueUrl (resulting in 502 from webServer)', async () => {
      issueRepository.setDependedIssueUrl.mockRejectedValue(
        new Error('API failure'),
      );
      await expect(
        handleSetDependedIssueUrl(
          contextForProject(projectWithDependedField()),
          {
            pjcode: 'acme',
            issueUrl: 'https://github.com/o/r/issues/1',
            dependedIssueUrl: 'https://github.com/o/r/issues/2',
          },
        ),
      ).rejects.toThrow('API failure');
    });

    it('keeps the append-only write without replaceExisting and never calls the replace path', async () => {
      issueRepository.setDependedIssueUrl.mockResolvedValue(undefined);
      await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: 'https://github.com/o/r/issues/2',
          projectItemId: 'PVTI_dep',
        },
      );
      expect(issueRepository.setDependedIssueUrl).toHaveBeenCalledTimes(1);
      expect(
        issueRepository.replaceDependedIssueUrlField,
      ).not.toHaveBeenCalled();
    });

    it('overwrites an existing depended issue URL in replace mode', async () => {
      issueRepository.replaceDependedIssueUrlField.mockResolvedValue(undefined);
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_dep',
            url: 'https://github.com/HiromiShikata/r/issues/1',
            isPr: false,
          },
        ],
        project: projectWithDependedField(),
        cacheUsed: false,
      });
      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/HiromiShikata/r/issues/1',
          dependedIssueUrl: 'https://github.com/o/r/issues/3',
          projectItemId: 'PVTI_dep',
          replaceExisting: true,
          openedToActionMs: 192_000,
          elapsedAction: 'set_depended_issue_url',
          elapsedValue: 'https://github.com/o/r/issues/3',
        },
      );
      expect(response.statusCode).toBe(200);
      expect(issueRepository.replaceDependedIssueUrlField).toHaveBeenCalledWith(
        projectWithDependedField(),
        expect.objectContaining({
          url: 'https://github.com/HiromiShikata/r/issues/1',
          itemId: 'PVTI_dep',
        }),
        'https://github.com/o/r/issues/3',
      );
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        'https://github.com/HiromiShikata/r/issues/1',
        formatConsoleElapsedTimeLine({
          openedToActionMs: 192_000,
          action: 'set_depended_issue_url',
          value: 'https://github.com/o/r/issues/3',
        }),
      );
      expect(issueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
    });

    it('PIN replaces the depended issue URL when the issue URL matches the project item', async () => {
      const itemUrl = 'https://github.com/o/r/issues/1';
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [{ ...issue, itemId: 'PVTI_dep', url: itemUrl, isPr: false }],
        project: projectWithDependedField(),
        cacheUsed: false,
      });
      issueRepository.replaceDependedIssueUrlField.mockResolvedValue(undefined);

      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: itemUrl,
          dependedIssueUrl: 'https://github.com/o/r/issues/3',
          projectItemId: 'PVTI_dep',
          replaceExisting: true,
        },
      );

      expect(response.statusCode).toBe(200);
      expect(
        issueRepository.replaceDependedIssueUrlField,
      ).toHaveBeenCalledTimes(1);
    });

    it('RED rejects replace mode when the issue URL does not match the project item', async () => {
      const itemUrl = 'https://github.com/o/r/issues/1';
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [{ ...issue, itemId: 'PVTI_dep', url: itemUrl, isPr: false }],
        project: projectWithDependedField(),
        cacheUsed: false,
      });

      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/99',
          dependedIssueUrl: 'https://github.com/o/r/issues/3',
          projectItemId: 'PVTI_dep',
          replaceExisting: true,
        },
      );

      expect(response.statusCode).toBe(403);
      expect(
        issueRepository.replaceDependedIssueUrlField,
      ).not.toHaveBeenCalled();
    });

    it('RED returns 400 in replace mode when the project item is absent', async () => {
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_other',
            url: 'https://github.com/o/r/issues/1',
            isPr: false,
          },
        ],
        project: projectWithDependedField(),
        cacheUsed: false,
      });

      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: 'https://github.com/o/r/issues/3',
          projectItemId: 'PVTI_dep',
          replaceExisting: true,
        },
      );

      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.replaceDependedIssueUrlField,
      ).not.toHaveBeenCalled();
    });

    it('RED rethrows getAllIssues errors in replace mode before writing', async () => {
      issueRepository.getAllIssues.mockRejectedValue(
        new Error('github unavailable'),
      );

      await expect(
        handleSetDependedIssueUrl(
          contextForProject(projectWithDependedField()),
          {
            pjcode: 'acme',
            issueUrl: 'https://github.com/o/r/issues/1',
            dependedIssueUrl: 'https://github.com/o/r/issues/3',
            projectItemId: 'PVTI_dep',
            replaceExisting: true,
          },
        ),
      ).rejects.toThrow('github unavailable');
      expect(
        issueRepository.replaceDependedIssueUrlField,
      ).not.toHaveBeenCalled();
    });

    it('clears the depended issue URL in replace mode when the value is empty', async () => {
      issueRepository.replaceDependedIssueUrlField.mockResolvedValue(undefined);
      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: '',
          projectItemId: 'PVTI_dep',
          replaceExisting: true,
        },
      );
      expect(response.statusCode).toBe(200);
      expect(issueRepository.replaceDependedIssueUrlField).toHaveBeenCalledWith(
        projectWithDependedField(),
        expect.objectContaining({ itemId: 'PVTI_dep' }),
        null,
      );
      expect(issueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
    });

    it('returns 400 in replace mode when projectItemId is missing', async () => {
      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: 'https://github.com/o/r/issues/3',
          replaceExisting: true,
        },
      );
      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.replaceDependedIssueUrlField,
      ).not.toHaveBeenCalled();
    });

    it('returns 400 in replace mode when dependedIssueUrl is not a string', async () => {
      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: 42,
          projectItemId: 'PVTI_dep',
          replaceExisting: true,
        },
      );
      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.replaceDependedIssueUrlField,
      ).not.toHaveBeenCalled();
    });

    it('returns 400 in replace mode when the project item no longer exists', async () => {
      issueRepository.replaceDependedIssueUrlField.mockRejectedValue(
        new StaleProjectItemError('PVTI_dep_stale'),
      );
      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: 'https://github.com/o/r/issues/3',
          projectItemId: 'PVTI_dep_stale',
          replaceExisting: true,
        },
      );
      expect(response.statusCode).toBe(400);
    });

    it('accepts a comma-separated list of GitHub issue URLs in replace mode', async () => {
      issueRepository.replaceDependedIssueUrlField.mockResolvedValue(undefined);
      const list =
        'https://github.com/o/r/issues/2, https://github.com/o/other-repo/issues/30';
      const response = await handleSetDependedIssueUrl(
        contextForProject(projectWithDependedField()),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: list,
          projectItemId: 'PVTI_dep',
          replaceExisting: true,
        },
      );
      expect(response.statusCode).toBe(200);
      expect(issueRepository.replaceDependedIssueUrlField).toHaveBeenCalledWith(
        projectWithDependedField(),
        expect.objectContaining({ itemId: 'PVTI_dep' }),
        list,
      );
    });

    it.each([
      {
        name: 'a single GitHub issue URL',
        dependedIssueUrl: 'https://github.com/o/r/issues/2',
      },
      {
        name: 'a single GitHub pull request URL',
        dependedIssueUrl: 'https://github.com/o/r/pull/2',
      },
      {
        name: 'a mixed list of issue and pull request URLs',
        dependedIssueUrl:
          'https://github.com/o/r/issues/2,https://github.com/o/other-repo/pull/30',
      },
    ])(
      'accepts $name in replace mode and writes the list unchanged',
      async ({ dependedIssueUrl }) => {
        issueRepository.replaceDependedIssueUrlField.mockResolvedValue(
          undefined,
        );
        const response = await handleSetDependedIssueUrl(
          contextForProject(projectWithDependedField()),
          {
            pjcode: 'acme',
            issueUrl: 'https://github.com/o/r/issues/1',
            dependedIssueUrl,
            projectItemId: 'PVTI_dep',
            replaceExisting: true,
          },
        );
        expect(response.statusCode).toBe(200);
        expect(
          issueRepository.replaceDependedIssueUrlField,
        ).toHaveBeenCalledWith(
          projectWithDependedField(),
          expect.objectContaining({ itemId: 'PVTI_dep' }),
          dependedIssueUrl,
        );
      },
    );

    it.each([
      ['free text', 'see the spec'],
      ['a non-GitHub issue URL', 'https://example.com/o/r/issues/1'],
      [
        'a GitHub pulls URL (not a valid form)',
        'https://github.com/o/r/pulls/1',
      ],
      [
        'a GitHub URL of an unsupported kind',
        'https://github.com/o/r/tree/main',
      ],
      [
        'a list with one invalid entry',
        'https://github.com/o/r/issues/2, not-a-url',
      ],
      [
        'a list with a valid pull request and one invalid entry',
        'https://github.com/o/r/pull/2, https://example.com/o/r/issues/1',
      ],
      ['an empty entry in the list', 'https://github.com/o/r/issues/2,'],
    ])(
      'rejects %s in replace mode without writing the field',
      async (_label, dependedIssueUrl) => {
        const response = await handleSetDependedIssueUrl(
          contextForProject(projectWithDependedField()),
          {
            pjcode: 'acme',
            issueUrl: 'https://github.com/o/r/issues/1',
            dependedIssueUrl,
            projectItemId: 'PVTI_dep',
            replaceExisting: true,
          },
        );
        expect(response.statusCode).toBe(400);
        expect(
          issueRepository.replaceDependedIssueUrlField,
        ).not.toHaveBeenCalled();
      },
    );

    it.each([
      {
        name: 'keeps a stored non-GitHub entry unchanged and adds a new GitHub issue URL',
        storedDependedIssueUrls: ['see the spec'],
        dependedIssueUrl: 'see the spec, https://github.com/o/r/issues/2',
        expectedStatusCode: 200,
        expectsWrite: true,
      },
      {
        name: 'rejects a new non-GitHub entry added next to a stored non-GitHub entry',
        storedDependedIssueUrls: ['see the spec'],
        dependedIssueUrl: 'see the spec, see the design',
        expectedStatusCode: 400,
        expectsWrite: false,
      },
      {
        name: 'rejects a new non-GitHub entry added to a stored list of GitHub URLs',
        storedDependedIssueUrls: ['https://github.com/o/r/issues/5'],
        dependedIssueUrl: 'https://github.com/o/r/issues/5, see the spec',
        expectedStatusCode: 400,
        expectsWrite: false,
      },
    ])(
      '$name',
      async ({
        storedDependedIssueUrls,
        dependedIssueUrl,
        expectedStatusCode,
        expectsWrite,
      }) => {
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          url: 'https://github.com/o/r/issues/1',
          dependedIssueUrls: storedDependedIssueUrls,
        });
        issueRepository.replaceDependedIssueUrlField.mockResolvedValue(
          undefined,
        );
        const response = await handleSetDependedIssueUrl(
          contextForProject(projectWithDependedField()),
          {
            pjcode: 'acme',
            issueUrl: 'https://github.com/o/r/issues/1',
            dependedIssueUrl,
            projectItemId: 'PVTI_dep',
            replaceExisting: true,
          },
        );
        expect(response.statusCode).toBe(expectedStatusCode);
        if (expectsWrite) {
          expect(
            issueRepository.replaceDependedIssueUrlField,
          ).toHaveBeenCalledWith(
            projectWithDependedField(),
            expect.objectContaining({ itemId: 'PVTI_dep' }),
            dependedIssueUrl,
          );
        } else {
          expect(
            issueRepository.replaceDependedIssueUrlField,
          ).not.toHaveBeenCalled();
        }
      },
    );

    it('propagates a non-stale error from the replace path', async () => {
      issueRepository.replaceDependedIssueUrlField.mockRejectedValue(
        new Error('GraphQL failure'),
      );
      await expect(
        handleSetDependedIssueUrl(
          contextForProject(projectWithDependedField()),
          {
            pjcode: 'acme',
            issueUrl: 'https://github.com/o/r/issues/1',
            dependedIssueUrl: 'https://github.com/o/r/issues/3',
            projectItemId: 'PVTI_dep',
            replaceExisting: true,
          },
        ),
      ).rejects.toThrow('GraphQL failure');
    });

    it('returns 400 in replace mode when the project has no depended issue URL field', async () => {
      const response = await handleSetDependedIssueUrl(
        contextForProject({
          ...project,
          dependedIssueUrlSeparatedByComma: null,
        }),
        {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: '',
          projectItemId: 'PVTI_dep',
          replaceExisting: true,
        },
      );
      expect(response.statusCode).toBe(400);
      expect(
        issueRepository.replaceDependedIssueUrlField,
      ).not.toHaveBeenCalled();
    });
  });

  describe('handleDeleteStory', () => {
    const projectWithStoriesToDelete = (): Project => ({
      ...project,
      url: 'https://github.com/orgs/acme-labs/projects/1',
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_keep',
            name: 'Keep this story',
            color: 'BLUE',
            description: '',
          },
          {
            id: 'opt_remove',
            name: 'Remove this story',
            color: 'GREEN',
            description: '',
          },
          {
            id: 'opt_also_keep',
            name: 'Also keep',
            color: 'RED',
            description: '',
          },
          {
            id: 'wms',
            name: 'workflow',
            color: 'BLUE',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    });

    const updateStoryList = jest.fn();
    const getProject = jest.fn();
    const projectRepositoryResolver = jest.fn(() => ({
      updateStoryList,
      getProject,
    }));

    const deleteStoryContext = (p: Project): ConsoleOperationContext => ({
      ...contextForProject(p),
      resolveProjectRepository: projectRepositoryResolver,
    });

    beforeEach(() => {
      updateStoryList.mockResolvedValue([]);
      getProject.mockResolvedValue(projectWithStoriesToDelete());
      projectRepositoryResolver.mockReturnValue({
        updateStoryList,
        getProject,
      });
      issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [],
        project: projectWithStoriesToDelete(),
        cacheUsed: false,
      });
      issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
      issueRepository.clearProjectField.mockResolvedValue(undefined);
    });

    const mockFreshIssues = (issues: Issue[]): void => {
      issueRepository.getAllIssues.mockResolvedValue({
        issues,
        project: projectWithStoriesToDelete(),
        cacheUsed: false,
      });
    };

    const mockFreshStoryMembership = (storyObjectMap: StoryObjectMap): void => {
      const tasks = storyObjectMap.get('opt_remove')?.issues ?? [];
      mockFreshIssues(
        tasks.map((task) =>
          Object.assign(task, { storyOptionId: 'opt_remove' }),
        ),
      );
    };

    const freshTask = (
      number: number,
      storyOptionId: string,
      overrides: Partial<Issue> = {},
    ): Issue => ({
      ...mock<Issue>(),
      url: `https://github.com/acme-labs/ops/issues/${number}`,
      itemId: `PVTI_fresh_${number}`,
      storyOptionId,
      isClosed: false,
      isPr: false,
      ...overrides,
    });

    const staleStoryObjectMapListing = (tasks: Issue[]): StoryObjectMap => {
      const { story } = projectWithStoriesToDelete();
      const storyToRemove = story?.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      return new Map([
        [
          storyToRemove.id,
          { story: storyToRemove, storyIssue: null, issues: tasks },
        ],
      ]);
    };

    it('does not close a task listed under the deleted option in the cache when its fresh story is another option', async () => {
      const p = projectWithStoriesToDelete();
      const staleTask = freshTask(201, 'opt_remove');
      const movedTask = freshTask(201, 'opt_keep');
      issueRepository.getStoryObjectMap.mockResolvedValue(
        staleStoryObjectMapListing([staleTask]),
      );
      mockFreshIssues([movedTask]);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalledWith(
        movedTask.url,
        expect.anything(),
      );
      expect(issueRepository.clearProjectField).not.toHaveBeenCalled();
      expect(issueRepository.getAllIssues).toHaveBeenCalledWith(p.id, {
        refresh: true,
      });
      const getAllIssuesOrder =
        issueRepository.getAllIssues.mock.invocationCallOrder[0];
      const updateStoryListOrder = updateStoryList.mock.invocationCallOrder[0];
      expect(getAllIssuesOrder).toBeLessThan(updateStoryListOrder);
    });

    it('clears the story field of a task whose fresh story is the deleted option by default and closes no task', async () => {
      const p = projectWithStoriesToDelete();
      const taskY = freshTask(202, 'opt_remove');
      const taskZ = freshTask(203, 'opt_keep');
      issueRepository.getStoryObjectMap.mockResolvedValue(
        staleStoryObjectMapListing([]),
      );
      mockFreshIssues([taskY, taskZ]);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
      expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
        expect.anything(),
        'storyField',
        taskY,
      );
      expect(issueRepository.clearProjectField).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        taskZ,
      );
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    });

    it('clears the story field of a task whose fresh story is the deleted option', async () => {
      const p = projectWithStoriesToDelete();
      const taskInRemoved = freshTask(204, 'opt_remove');
      const taskMoved = freshTask(205, 'opt_keep');
      issueRepository.getStoryObjectMap.mockResolvedValue(
        staleStoryObjectMapListing([taskMoved]),
      );
      mockFreshIssues([taskInRemoved, taskMoved]);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
      expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
        expect.anything(),
        'storyField',
        taskInRemoved,
      );
      expect(issueRepository.clearProjectField).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        taskMoved,
      );
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    });

    it('calls updateStoryList with the filtered list and returns 200', async () => {
      const p = projectWithStoriesToDelete();
      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual(expect.objectContaining({ ok: true }));
      expect(updateStoryList).toHaveBeenCalledWith(p, [
        {
          id: 'opt_keep',
          name: 'Keep this story',
          color: 'BLUE',
          description: '',
        },
        {
          id: 'opt_also_keep',
          name: 'Also keep',
          color: 'RED',
          description: '',
        },
        {
          id: 'wms',
          name: 'workflow',
          color: 'BLUE',
          description: '',
        },
      ]);
    });

    it('resolves the project repository using the project url', async () => {
      const p = projectWithStoriesToDelete();
      await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      expect(projectRepositoryResolver).toHaveBeenCalledWith(p.url);
    });

    it('uses the freshly-fetched project fieldId, not the stale cached fieldId, when calling updateStoryList', async () => {
      const staleProject: Project = {
        ...projectWithStoriesToDelete(),
        story: {
          name: 'Story',
          fieldId: 'stale_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_keep',
              name: 'Keep this story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_remove',
              name: 'Remove this story',
              color: 'GREEN',
              description: '',
            },
            {
              id: 'opt_also_keep',
              name: 'Also keep',
              color: 'RED',
              description: '',
            },
            {
              id: 'wms',
              name: 'workflow',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const freshProject: Project = {
        ...staleProject,
        story: {
          name: 'Story',
          fieldId: 'fresh_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_keep',
              name: 'Keep this story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_remove',
              name: 'Remove this story',
              color: 'GREEN',
              description: '',
            },
            {
              id: 'opt_also_keep',
              name: 'Also keep',
              color: 'RED',
              description: '',
            },
            {
              id: 'wms',
              name: 'workflow',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const projectRepository =
        mock<Pick<ProjectRepository, 'updateStoryList' | 'getProject'>>();
      projectRepository.updateStoryList.mockResolvedValue([]);
      projectRepository.getProject.mockResolvedValue(freshProject);
      const response = await handleDeleteStory(
        {
          ...deleteStoryContext(staleProject),
          resolveProjectRepository: () => projectRepository,
        },
        {
          pjcode: 'acme',
          storyOptionId: 'opt_remove',
        },
      );
      expect(response.statusCode).toBe(200);
      const [calledProject] = projectRepository.updateStoryList.mock.calls[0];
      expect(calledProject.story?.fieldId).toBe('fresh_field_id');
    });

    it('uses the freshly-fetched project fieldId, not the stale cached fieldId, when clearing the story field on open tasks in the background', async () => {
      const staleProject: Project = {
        ...projectWithStoriesToDelete(),
        story: {
          name: 'Story',
          fieldId: 'stale_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_keep',
              name: 'Keep this story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_remove',
              name: 'Remove this story',
              color: 'GREEN',
              description: '',
            },
            {
              id: 'wms',
              name: 'workflow',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const freshProject: Project = {
        ...staleProject,
        story: {
          name: 'Story',
          fieldId: 'fresh_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_keep',
              name: 'Keep this story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_remove',
              name: 'Remove this story',
              color: 'GREEN',
              description: '',
            },
            {
              id: 'wms',
              name: 'workflow',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const projectRepository =
        mock<Pick<ProjectRepository, 'updateStoryList' | 'getProject'>>();
      projectRepository.updateStoryList.mockResolvedValue([]);
      projectRepository.getProject.mockResolvedValue(freshProject);
      const { story } = staleProject;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const openTask: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/100',
        isClosed: false,
        isPr: false,
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [
          storyToRemove.id,
          { story: storyToRemove, storyIssue: null, issues: [openTask] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const response = await handleDeleteStory(
        {
          ...deleteStoryContext(staleProject),
          resolveProjectRepository: () => projectRepository,
        },
        {
          pjcode: 'acme',
          storyOptionId: 'opt_remove',
        },
      );
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
      expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
        expect.anything(),
        'fresh_field_id',
        openTask,
      );
    });

    it('calls invalidateProject after a successful delete', async () => {
      const p = projectWithStoriesToDelete();
      const invalidateProject = jest.fn();
      const ctx: ConsoleOperationContext = {
        ...deleteStoryContext(p),
        invalidateProject,
      };
      await handleDeleteStory(ctx, {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      expect(invalidateProject).toHaveBeenCalledWith('acme');
    });

    it('returns 502 when resolveProjectRepository is null', async () => {
      const response = await handleDeleteStory(
        contextForProject(projectWithStoriesToDelete()),
        { pjcode: 'acme', storyOptionId: 'opt_remove' },
      );
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'project repository is not configured' },
      });
    });

    it('returns 400 when storyOptionId is missing', async () => {
      const response = await handleDeleteStory(
        deleteStoryContext(projectWithStoriesToDelete()),
        { pjcode: 'acme' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'storyOptionId is required' },
      });
    });

    it('returns 400 when pjcode is not configured', async () => {
      const response = await handleDeleteStory(
        deleteStoryContext(projectWithStoriesToDelete()),
        { pjcode: 'unknown', storyOptionId: 'opt_remove' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'no project configured for pjcode "unknown"' },
      });
    });

    it('returns 400 when the project has no story field', async () => {
      const projectWithoutStory: Project = {
        ...projectWithStoriesToDelete(),
        story: null,
      };
      const response = await handleDeleteStory(
        deleteStoryContext(projectWithoutStory),
        { pjcode: 'acme', storyOptionId: 'opt_remove' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'project does not have a story field' },
      });
    });

    it('returns 400 when the story option is not found', async () => {
      const response = await handleDeleteStory(
        deleteStoryContext(projectWithStoriesToDelete()),
        { pjcode: 'acme', storyOptionId: 'opt_nonexistent' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'story option "opt_nonexistent" not found in project' },
      });
    });

    it('returns 400 when attempting to delete the workflow management story', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const wmsId = story.workflowManagementStory.id;
      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: wmsId,
      });
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'cannot delete the workflow management story' },
      });
    });

    it('rejects deleting the workflow management story without fetching the fresh project or the story object map', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const wmsId = story.workflowManagementStory.id;
      const localGetProject = jest.fn();
      const ctx: ConsoleOperationContext = {
        ...deleteStoryContext(p),
        resolveProjectRepository: () => ({
          updateStoryList: jest.fn(),
          getProject: localGetProject,
        }),
      };
      await handleDeleteStory(ctx, {
        pjcode: 'acme',
        storyOptionId: wmsId,
      });
      expect(localGetProject).not.toHaveBeenCalled();
      expect(issueRepository.getStoryObjectMap).not.toHaveBeenCalled();
    });

    it('closes the story issue when one exists in the project', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const storyIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/42',
        title: 'Remove this story',
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [storyToRemove.id, { story: storyToRemove, storyIssue, issues: [] }],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/acme-labs/ops/issues/42',
        'completed',
      );
    });

    it('does not call closeIssueByUrl when the story has no associated issue', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const storyObjectMap: StoryObjectMap = new Map([
        [
          storyToRemove.id,
          { story: storyToRemove, storyIssue: null, issues: [] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    });

    it('returns 502 when the project URL has no extractable owner', async () => {
      const p: Project = {
        ...projectWithStoriesToDelete(),
        url: 'https://example.com/invalid/project/url',
      };
      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'cannot determine project owner from project URL' },
      });
    });

    it('returns 200 even when closeIssueByUrl throws after story deletion', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const storyIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/42',
        title: 'Remove this story',
      };
      issueRepository.getStoryObjectMap.mockResolvedValue(
        new Map([
          [storyToRemove.id, { story: storyToRemove, storyIssue, issues: [] }],
        ]),
      );
      issueRepository.closeIssueByUrl.mockRejectedValue(
        new Error('network error'),
      );

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
    });

    it('does not close tasks that are already closed when the story is deleted', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const closedTask: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/101',
        isClosed: true,
        isPr: false,
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [
          storyToRemove.id,
          { story: storyToRemove, storyIssue: null, issues: [closedTask] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    });

    it('does not close pull requests assigned to the story when the story is deleted', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const openPr: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/pull/200',
        isClosed: false,
        isPr: true,
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [
          storyToRemove.id,
          { story: storyToRemove, storyIssue: null, issues: [openPr] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    });

    it('returns 200 before issue closing completes in the background', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const storyIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/42',
        title: 'Remove this story',
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [storyToRemove.id, { story: storyToRemove, storyIssue, issues: [] }],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);
      let resolveCloseIssue!: () => void;
      const closeIssuePromise = new Promise<void>((resolve) => {
        resolveCloseIssue = resolve;
      });
      issueRepository.closeIssueByUrl.mockReturnValue(closeIssuePromise);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });

      expect(response.statusCode).toBe(200);
      let backgroundTaskResolved = false;
      const backgroundTaskResult = response.backgroundTask?.then(() => {
        backgroundTaskResolved = true;
      });
      expect(backgroundTaskResolved).toBe(false);

      resolveCloseIssue();
      await backgroundTaskResult;
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/acme-labs/ops/issues/42',
        'completed',
      );
    });

    it('preserves story options added server-side after cache was populated when deleting a story', async () => {
      const cachedProject = projectWithStoriesToDelete();
      const cachedStory = cachedProject.story;
      if (cachedStory === null) throw new Error('cachedStory must not be null');
      const serverFreshProject: Project = {
        ...cachedProject,
        story: {
          ...cachedStory,
          stories: [
            ...cachedStory.stories,
            {
              id: 'opt_server_only',
              name: 'Server only story',
              color: 'PURPLE' as const,
              description: '',
            },
          ],
        },
      };
      const localUpdateStoryList = jest.fn().mockResolvedValue([]);
      const localGetProject = jest.fn().mockResolvedValue(serverFreshProject);
      const ctx: ConsoleOperationContext = {
        ...deleteStoryContext(cachedProject),
        resolveProjectRepository: () => ({
          updateStoryList: localUpdateStoryList,
          getProject: localGetProject,
        }),
      };
      await handleDeleteStory(ctx, {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      expect(localUpdateStoryList).toHaveBeenCalledWith(
        expect.anything(),
        expect.arrayContaining([
          expect.objectContaining({ id: 'opt_server_only' }),
        ]),
      );
      expect(localUpdateStoryList).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.arrayContaining([expect.objectContaining({ id: 'opt_remove' })]),
      );
    });

    it('removes closed tasks from all tab list.json files', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const taskItemId = 'PVTI_task_for_list_removal';
      const openTask: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/100',
        itemId: taskItemId,
        isClosed: false,
        isPr: false,
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [
          storyToRemove.id,
          { story: storyToRemove, storyIssue: null, issues: [openTask] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const tabsWithItem = ['todo-by-human', 'queued'];
      for (const tab of tabsWithItem) {
        const tabDir = path.join(baseDir, 'acme', tab);
        fs.mkdirSync(tabDir, { recursive: true });
        fs.writeFileSync(
          path.join(tabDir, 'list.json'),
          JSON.stringify({ items: [{ projectItemId: taskItemId }] }),
        );
      }

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      for (const tab of tabsWithItem) {
        const filePath = path.join(baseDir, 'acme', tab, 'list.json');
        const data: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        expect(data).toMatchObject({ items: [] });
      }
    });

    it('removes the story issue from all tab list.json files', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const storyItemId = 'PVTI_story_for_list_removal';
      const storyIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/42',
        itemId: storyItemId,
        title: 'Remove this story',
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [storyToRemove.id, { story: storyToRemove, storyIssue, issues: [] }],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const tabsWithItem = ['stories', 'workflow-blocker'];
      for (const tab of tabsWithItem) {
        const tabDir = path.join(baseDir, 'acme', tab);
        fs.mkdirSync(tabDir, { recursive: true });
        fs.writeFileSync(
          path.join(tabDir, 'list.json'),
          JSON.stringify({ items: [{ projectItemId: storyItemId }] }),
        );
      }

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      for (const tab of tabsWithItem) {
        const filePath = path.join(baseDir, 'acme', tab, 'list.json');
        const data: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        expect(data).toMatchObject({ items: [] });
      }
    });

    it('does not fail when consoleDataOutputDir is null', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const openTask: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/100',
        itemId: 'PVTI_task_null_dir',
        isClosed: false,
        isPr: false,
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [
          storyToRemove.id,
          { story: storyToRemove, storyIssue: null, issues: [openTask] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const ctx: ConsoleOperationContext = {
        ...deleteStoryContext(p),
        consoleDataOutputDir: null,
      };

      const response = await handleDeleteStory(ctx, {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
    });

    it('clears the story field on open tasks', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const openTask: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/100',
        isClosed: false,
        isPr: false,
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [
          storyToRemove.id,
          { story: storyToRemove, storyIssue: null, issues: [openTask] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
      expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
        expect.anything(),
        'storyField',
        openTask,
      );
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalledWith(
        'https://github.com/acme-labs/ops/issues/100',
        expect.anything(),
      );
    });

    it('closes the story issue even', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const storyIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/42',
        title: 'Remove this story',
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [storyToRemove.id, { story: storyToRemove, storyIssue, issues: [] }],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/acme-labs/ops/issues/42',
        'completed',
      );
    });

    it('returns 200 even when clearProjectField throws', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const openTask: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/103',
        isClosed: false,
        isPr: false,
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [
          storyToRemove.id,
          { story: storyToRemove, storyIssue: null, issues: [openTask] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);
      issueRepository.clearProjectField.mockRejectedValue(
        new Error('network error'),
      );

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
    });

    it('does not call clearProjectField for closed tasks', async () => {
      const p = projectWithStoriesToDelete();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRemove = story.stories.find((s) => s.id === 'opt_remove');
      if (storyToRemove === undefined)
        throw new Error('test fixture must have opt_remove story');
      const closedTask: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/104',
        isClosed: true,
        isPr: false,
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [
          storyToRemove.id,
          { story: storyToRemove, storyIssue: null, issues: [closedTask] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      mockFreshStoryMembership(storyObjectMap);

      const response = await handleDeleteStory(deleteStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_remove',
      });
      await response.backgroundTask;

      expect(issueRepository.clearProjectField).not.toHaveBeenCalled();
    });

    describe('deleting a story never closes a task', () => {
      const requestBodies: {
        name: string;
        extraBody: Record<string, boolean>;
      }[] = [
        { name: 'request without a deleteChildTasks key', extraBody: {} },
        {
          name: 'request with deleteChildTasks true',
          extraBody: { deleteChildTasks: true },
        },
        {
          name: 'request with deleteChildTasks false',
          extraBody: { deleteChildTasks: false },
        },
      ];

      it.each(requestBodies)(
        'clears the story field of open tasks, keeps them open and closes only the story issue for a $name',
        async ({ extraBody }) => {
          const p = projectWithStoriesToDelete();
          const { story } = p;
          if (story === null) throw new Error('test fixture must have story');
          const storyToRemove = story.stories.find(
            (s) => s.id === 'opt_remove',
          );
          if (storyToRemove === undefined)
            throw new Error('test fixture must have opt_remove story');
          const storyIssue: Issue = {
            ...mock<Issue>(),
            url: 'https://github.com/acme-labs/ops/issues/42',
            title: 'Remove this story',
          };
          const firstOpenTask: Issue = {
            ...mock<Issue>(),
            url: 'https://github.com/acme-labs/ops/issues/201',
            isClosed: false,
            isPr: false,
          };
          const secondOpenTask: Issue = {
            ...mock<Issue>(),
            url: 'https://github.com/acme-labs/ops/issues/202',
            isClosed: false,
            isPr: false,
          };
          const closedTask: Issue = {
            ...mock<Issue>(),
            url: 'https://github.com/acme-labs/ops/issues/203',
            isClosed: true,
            isPr: false,
          };
          const pullRequest: Issue = {
            ...mock<Issue>(),
            url: 'https://github.com/acme-labs/ops/pull/204',
            isClosed: false,
            isPr: true,
          };
          const storyObjectMap: StoryObjectMap = new Map([
            [
              storyToRemove.id,
              {
                story: storyToRemove,
                storyIssue,
                issues: [
                  firstOpenTask,
                  secondOpenTask,
                  closedTask,
                  pullRequest,
                ],
              },
            ],
          ]);
          issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
          mockFreshStoryMembership(storyObjectMap);

          const response = await handleDeleteStory(deleteStoryContext(p), {
            pjcode: 'acme',
            storyOptionId: 'opt_remove',
            ...extraBody,
          });
          await response.backgroundTask;

          expect(response.statusCode).toBe(200);
          expect(issueRepository.clearProjectField).toHaveBeenCalledTimes(2);
          expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
            expect.anything(),
            'storyField',
            firstOpenTask,
          );
          expect(issueRepository.clearProjectField).toHaveBeenCalledWith(
            expect.anything(),
            'storyField',
            secondOpenTask,
          );
          expect(issueRepository.closeIssueByUrl.mock.calls).toEqual([
            ['https://github.com/acme-labs/ops/issues/42', 'completed'],
          ]);
        },
      );
    });

    describe('storyOptionId existence in cached vs. freshly-fetched data (issue #2603)', () => {
      const buildStoryOption = (id: string) => ({
        id,
        name: `Story ${id}`,
        color: 'BLUE' as const,
        description: '',
      });

      const existenceCases: {
        name: string;
        cachedIds: string[];
        freshIds: string[];
        expectedStatusCode: number;
        expectDeletionApplied: boolean;
      }[] = [
        {
          name: 'row 1: storyOptionId exists in both cached and fresh data -> succeeds',
          cachedIds: ['opt_other', 'opt_target'],
          freshIds: ['opt_other', 'opt_target'],
          expectedStatusCode: 200,
          expectDeletionApplied: true,
        },
        {
          name: 'row 2: storyOptionId absent from cached data but present in fresh data (recently added/renamed story) -> succeeds',
          cachedIds: ['opt_other'],
          freshIds: ['opt_other', 'opt_target'],
          expectedStatusCode: 200,
          expectDeletionApplied: true,
        },
        {
          name: 'row 3: storyOptionId present in cached data but absent from fresh data (recently deleted story) -> returns not-found error and deletes nothing',
          cachedIds: ['opt_other', 'opt_target'],
          freshIds: ['opt_other'],
          expectedStatusCode: 400,
          expectDeletionApplied: false,
        },
        {
          name: 'row 4: storyOptionId absent from both cached and fresh data -> returns not-found error',
          cachedIds: ['opt_other'],
          freshIds: ['opt_other'],
          expectedStatusCode: 400,
          expectDeletionApplied: false,
        },
      ];

      it.each(existenceCases)(
        '$name',
        async ({
          cachedIds,
          freshIds,
          expectedStatusCode,
          expectDeletionApplied,
        }) => {
          const cachedProject: Project = {
            ...project,
            url: 'https://github.com/orgs/acme-labs/projects/1',
            story: {
              name: 'Story',
              fieldId: 'storyField',
              databaseId: 1,
              stories: cachedIds.map(buildStoryOption),
              workflowManagementStory: { id: 'wms', name: 'workflow' },
            },
          };
          const cachedStory = cachedProject.story;
          if (cachedStory === null)
            throw new Error('cachedStory must not be null');
          const freshProject: Project = {
            ...cachedProject,
            story: { ...cachedStory, stories: freshIds.map(buildStoryOption) },
          };
          const localUpdateStoryList = jest.fn().mockResolvedValue([]);
          const localGetProject = jest.fn().mockResolvedValue(freshProject);
          const response = await handleDeleteStory(
            {
              ...contextForProject(cachedProject),
              resolveProjectRepository: () => ({
                updateStoryList: localUpdateStoryList,
                getProject: localGetProject,
              }),
            },
            { pjcode: 'acme', storyOptionId: 'opt_target' },
          );
          expect(response.statusCode).toBe(expectedStatusCode);
          if (expectDeletionApplied) {
            expect(localUpdateStoryList).toHaveBeenCalledTimes(1);
            expect(localUpdateStoryList).toHaveBeenCalledWith(
              expect.anything(),
              expect.not.arrayContaining([
                expect.objectContaining({ id: 'opt_target' }),
              ]),
            );
          } else {
            expect(localUpdateStoryList).not.toHaveBeenCalled();
          }
        },
      );
    });

    describe('fresh story option resolution and story object map fetch concurrency (issue #2619)', () => {
      it('fetches the fresh story option and the story object map concurrently and issues the story list write only after both reads settle', async () => {
        const p = projectWithStoriesToDelete();
        let resolveGetProject!: (value: Project | null) => void;
        const getProjectPromise = new Promise<Project | null>((resolve) => {
          resolveGetProject = resolve;
        });
        const localGetProject = jest.fn().mockReturnValue(getProjectPromise);
        const localUpdateStoryList = jest.fn().mockResolvedValue([]);
        const ctx: ConsoleOperationContext = {
          ...deleteStoryContext(p),
          resolveProjectRepository: () => ({
            updateStoryList: localUpdateStoryList,
            getProject: localGetProject,
          }),
        };

        let resolveStoryObjectMap!: (value: StoryObjectMap) => void;
        const storyObjectMapPromise = new Promise<StoryObjectMap>((resolve) => {
          resolveStoryObjectMap = resolve;
        });
        issueRepository.getStoryObjectMap.mockReturnValue(
          storyObjectMapPromise,
        );

        const responsePromise = handleDeleteStory(ctx, {
          pjcode: 'acme',
          storyOptionId: 'opt_remove',
        });

        await new Promise((resolve) => setImmediate(resolve));

        expect(localGetProject).toHaveBeenCalledTimes(1);
        expect(issueRepository.getStoryObjectMap).toHaveBeenCalledTimes(1);
        expect(localUpdateStoryList).not.toHaveBeenCalled();

        resolveStoryObjectMap(new Map());
        await new Promise((resolve) => setImmediate(resolve));
        expect(localUpdateStoryList).not.toHaveBeenCalled();

        resolveGetProject(p);
        const response = await responsePromise;

        expect(response.statusCode).toBe(200);
        expect(localUpdateStoryList).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('handleStoryRename', () => {
    const projectWithStoriesToRename = (): Project => ({
      ...project,
      url: 'https://github.com/orgs/acme-labs/projects/1',
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_alpha',
            name: 'Alpha story',
            color: 'BLUE',
            description: '',
          },
          {
            id: 'opt_beta',
            name: 'Beta story',
            color: 'GREEN',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    });

    const updateStoryList = jest.fn();
    const renameGetProject = jest.fn();
    const projectRepositoryResolver = jest.fn(() => ({
      updateStoryList,
      getProject: renameGetProject,
    }));

    const renameStoryContext = (p: Project): ConsoleOperationContext => ({
      ...contextForProject(p),
      resolveProjectRepository: projectRepositoryResolver,
    });

    beforeEach(() => {
      updateStoryList.mockResolvedValue([]);
      renameGetProject.mockResolvedValue(projectWithStoriesToRename());
      projectRepositoryResolver.mockReturnValue({
        updateStoryList,
        getProject: renameGetProject,
      });
      issueRepository.getStoryObjectMap.mockResolvedValue(new Map());
      issueRepository.updateIssue.mockResolvedValue(undefined);
    });

    it('calls updateStoryList with the renamed list and returns 200', async () => {
      const p = projectWithStoriesToRename();
      const response = await handleStoryRename(renameStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_alpha',
        newName: 'Alpha renamed',
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual(expect.objectContaining({ ok: true }));
      expect(updateStoryList).toHaveBeenCalledWith(p, [
        {
          id: 'opt_alpha',
          name: 'Alpha renamed',
          color: 'BLUE',
          description: '',
        },
        {
          id: 'opt_beta',
          name: 'Beta story',
          color: 'GREEN',
          description: '',
        },
      ]);
    });

    it('uses the freshly-fetched project fieldId, not the stale cached fieldId, when calling updateStoryList', async () => {
      const staleProject: Project = {
        ...projectWithStoriesToRename(),
        story: {
          name: 'Story',
          fieldId: 'stale_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_alpha',
              name: 'Alpha story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_beta',
              name: 'Beta story',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const freshProject: Project = {
        ...staleProject,
        story: {
          name: 'Story',
          fieldId: 'fresh_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_alpha',
              name: 'Alpha story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'opt_beta',
              name: 'Beta story',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const projectRepository =
        mock<Pick<ProjectRepository, 'updateStoryList' | 'getProject'>>();
      projectRepository.updateStoryList.mockResolvedValue([]);
      projectRepository.getProject.mockResolvedValue(freshProject);
      const response = await handleStoryRename(
        {
          ...renameStoryContext(staleProject),
          resolveProjectRepository: () => projectRepository,
        },
        {
          pjcode: 'acme',
          storyOptionId: 'opt_alpha',
          newName: 'Alpha renamed',
        },
      );
      expect(response.statusCode).toBe(200);
      const [calledProject] = projectRepository.updateStoryList.mock.calls[0];
      expect(calledProject.story?.fieldId).toBe('fresh_field_id');
    });

    it('calls invalidateProject after a successful rename', async () => {
      const p = projectWithStoriesToRename();
      const invalidateProject = jest.fn();
      const ctx: ConsoleOperationContext = {
        ...renameStoryContext(p),
        invalidateProject,
      };
      await handleStoryRename(ctx, {
        pjcode: 'acme',
        storyOptionId: 'opt_alpha',
        newName: 'Alpha renamed',
      });
      expect(invalidateProject).toHaveBeenCalledWith('acme');
    });

    it('returns 502 when resolveProjectRepository is null', async () => {
      const response = await handleStoryRename(
        contextForProject(projectWithStoriesToRename()),
        { pjcode: 'acme', storyOptionId: 'opt_alpha', newName: 'New name' },
      );
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'project repository is not configured' },
      });
    });

    it('returns 400 when storyOptionId is missing', async () => {
      const response = await handleStoryRename(
        renameStoryContext(projectWithStoriesToRename()),
        { pjcode: 'acme', newName: 'New name' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'storyOptionId is required' },
      });
    });

    it('returns 400 when newName is missing', async () => {
      const response = await handleStoryRename(
        renameStoryContext(projectWithStoriesToRename()),
        { pjcode: 'acme', storyOptionId: 'opt_alpha' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'newName is required' },
      });
    });

    it('returns 400 when pjcode is not configured', async () => {
      const response = await handleStoryRename(
        renameStoryContext(projectWithStoriesToRename()),
        { pjcode: 'unknown', storyOptionId: 'opt_alpha', newName: 'New name' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'no project configured for pjcode "unknown"' },
      });
    });

    it('returns 400 when the project has no story field', async () => {
      const projectWithoutStory: Project = {
        ...projectWithStoriesToRename(),
        story: null,
      };
      const response = await handleStoryRename(
        renameStoryContext(projectWithoutStory),
        { pjcode: 'acme', storyOptionId: 'opt_alpha', newName: 'New name' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'project does not have a story field' },
      });
    });

    it('returns 400 when the story option is not found', async () => {
      const response = await handleStoryRename(
        renameStoryContext(projectWithStoriesToRename()),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_nonexistent',
          newName: 'New name',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'story option "opt_nonexistent" not found in project' },
      });
    });

    it('returns 502 when the project URL has no extractable owner', async () => {
      const p: Project = {
        ...projectWithStoriesToRename(),
        url: 'https://example.com/invalid/project/url',
      };
      const response = await handleStoryRename(renameStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_alpha',
        newName: 'New name',
      });
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'cannot determine project owner from project URL' },
      });
    });

    it('calls updateIssue with the new title when the story has an associated issue', async () => {
      const p = projectWithStoriesToRename();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRename = story.stories.find((s) => s.id === 'opt_alpha');
      if (storyToRename === undefined)
        throw new Error('test fixture must have opt_alpha story');
      const storyIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/10',
        title: 'Alpha story',
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [storyToRename.id, { story: storyToRename, storyIssue, issues: [] }],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);

      const response = await handleStoryRename(renameStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_alpha',
        newName: 'Alpha renamed',
      });
      await response.backgroundTask;

      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateIssue).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Alpha renamed' }),
      );
    });

    it('does not call updateIssue when the story has no associated issue', async () => {
      const p = projectWithStoriesToRename();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRename = story.stories.find((s) => s.id === 'opt_alpha');
      if (storyToRename === undefined)
        throw new Error('test fixture must have opt_alpha story');
      const storyObjectMap: StoryObjectMap = new Map([
        [
          storyToRename.id,
          { story: storyToRename, storyIssue: null, issues: [] },
        ],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);

      const response = await handleStoryRename(renameStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_alpha',
        newName: 'Alpha renamed',
      });
      await response.backgroundTask;

      expect(issueRepository.updateIssue).not.toHaveBeenCalled();
    });

    it('includes story options added server-side after cache was populated in the renamed list', async () => {
      const p = projectWithStoriesToRename();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const freshProject: Project = {
        ...p,
        story: {
          ...story,
          stories: [
            ...story.stories,
            {
              id: 'opt_server_only',
              name: 'Server only',
              color: 'PURPLE' as const,
              description: '',
            },
          ],
        },
      };
      renameGetProject.mockResolvedValue(freshProject);
      const response = await handleStoryRename(renameStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_alpha',
        newName: 'Alpha renamed',
      });
      expect(response.statusCode).toBe(200);
      expect(updateStoryList).toHaveBeenCalledWith(
        expect.anything(),
        expect.arrayContaining([
          expect.objectContaining({ id: 'opt_server_only' }),
        ]),
      );
    });

    it('returns the response before the story issue lookup resolves, then renames the issue once the background task completes', async () => {
      const p = projectWithStoriesToRename();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRename = story.stories.find((s) => s.id === 'opt_alpha');
      if (storyToRename === undefined)
        throw new Error('test fixture must have opt_alpha story');
      const storyIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/10',
        title: 'Alpha story',
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [storyToRename.id, { story: storyToRename, storyIssue, issues: [] }],
      ]);
      let resolveGetStoryObjectMap!: () => void;
      const getStoryObjectMapPromise = new Promise<void>((resolve) => {
        resolveGetStoryObjectMap = resolve;
      });
      issueRepository.getStoryObjectMap.mockReturnValue(
        getStoryObjectMapPromise.then(() => storyObjectMap),
      );

      const racedOutcome = await Promise.race([
        handleStoryRename(renameStoryContext(p), {
          pjcode: 'acme',
          storyOptionId: 'opt_alpha',
          newName: 'Alpha renamed',
        }).then((response) => ({ kind: 'responded' as const, response })),
        new Promise<{ kind: 'timedOut' }>((resolve) =>
          setTimeout(() => resolve({ kind: 'timedOut' }), 50),
        ),
      ]);

      expect(racedOutcome.kind).toBe('responded');
      if (racedOutcome.kind !== 'responded') {
        resolveGetStoryObjectMap();
        return;
      }
      const { response } = racedOutcome;
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual(expect.objectContaining({ ok: true }));
      expect(issueRepository.updateIssue).not.toHaveBeenCalled();

      resolveGetStoryObjectMap();
      await response.backgroundTask;
      expect(issueRepository.updateIssue).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Alpha renamed' }),
      );
    });

    it('logs the error and does not throw out of the background task when the background story issue rename fails', async () => {
      const p = projectWithStoriesToRename();
      const { story } = p;
      if (story === null) throw new Error('test fixture must have story');
      const storyToRename = story.stories.find((s) => s.id === 'opt_alpha');
      if (storyToRename === undefined)
        throw new Error('test fixture must have opt_alpha story');
      const storyIssue: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/ops/issues/10',
        title: 'Alpha story',
      };
      const storyObjectMap: StoryObjectMap = new Map([
        [storyToRename.id, { story: storyToRename, storyIssue, issues: [] }],
      ]);
      issueRepository.getStoryObjectMap.mockResolvedValue(storyObjectMap);
      const updateIssueError = new Error('update issue failed upstream');
      issueRepository.updateIssue.mockRejectedValue(updateIssueError);
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {});

      const response = await handleStoryRename(renameStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_alpha',
        newName: 'Alpha renamed',
      });
      await expect(response.backgroundTask).resolves.toBeUndefined();

      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(consoleErrorSpy.mock.calls.flat()).toContain(updateIssueError);
      consoleErrorSpy.mockRestore();
    });

    it('logs the error and does not throw out of the background task when the story object map lookup fails', async () => {
      const p = projectWithStoriesToRename();
      const storyObjectMapError = new Error(
        'story object map lookup failed upstream',
      );
      issueRepository.getStoryObjectMap.mockRejectedValue(storyObjectMapError);
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => {});

      const response = await handleStoryRename(renameStoryContext(p), {
        pjcode: 'acme',
        storyOptionId: 'opt_alpha',
        newName: 'Alpha renamed',
      });
      await expect(response.backgroundTask).resolves.toBeUndefined();

      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(consoleErrorSpy.mock.calls.flat()).toContain(storyObjectMapError);
      consoleErrorSpy.mockRestore();
    });
  });

  describe('handleStoryUpdateDescription', () => {
    const projectWithStoriesToUpdateDescription = (): Project => ({
      ...project,
      url: 'https://github.com/orgs/acme-labs/projects/1',
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'opt_alpha',
            name: 'Alpha story',
            color: 'BLUE',
            description: 'Original description',
          },
          {
            id: 'opt_beta',
            name: 'Beta story',
            color: 'GREEN',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    });

    const updateDescriptionStoryList = jest.fn();
    const descGetProject = jest.fn();
    const descProjectRepositoryResolver = jest.fn(() => ({
      updateStoryList: updateDescriptionStoryList,
      getProject: descGetProject,
    }));

    const descriptionContext = (p: Project): ConsoleOperationContext => ({
      ...contextForProject(p),
      resolveProjectRepository: descProjectRepositoryResolver,
    });

    beforeEach(() => {
      updateDescriptionStoryList.mockResolvedValue([]);
      descGetProject.mockResolvedValue(projectWithStoriesToUpdateDescription());
      descProjectRepositoryResolver.mockReturnValue({
        updateStoryList: updateDescriptionStoryList,
        getProject: descGetProject,
      });
    });

    it('calls updateStoryList with the updated description and returns 200', async () => {
      const p = projectWithStoriesToUpdateDescription();
      const response = await handleStoryUpdateDescription(
        descriptionContext(p),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_alpha',
          description: 'Updated description',
        },
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual(expect.objectContaining({ ok: true }));
      expect(updateDescriptionStoryList).toHaveBeenCalledWith(p, [
        {
          id: 'opt_alpha',
          name: 'Alpha story',
          color: 'BLUE',
          description: 'Updated description',
        },
        {
          id: 'opt_beta',
          name: 'Beta story',
          color: 'GREEN',
          description: '',
        },
      ]);
    });

    it('allows clearing a description to empty string', async () => {
      const p = projectWithStoriesToUpdateDescription();
      const response = await handleStoryUpdateDescription(
        descriptionContext(p),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_alpha',
          description: '',
        },
      );
      expect(response.statusCode).toBe(200);
      expect(updateDescriptionStoryList).toHaveBeenCalledWith(
        expect.anything(),
        expect.arrayContaining([
          expect.objectContaining({ id: 'opt_alpha', description: '' }),
        ]),
      );
    });

    it('uses the freshly-fetched project fieldId, not the stale cached fieldId, when calling updateStoryList', async () => {
      const staleProject: Project = {
        ...projectWithStoriesToUpdateDescription(),
        story: {
          name: 'Story',
          fieldId: 'stale_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_alpha',
              name: 'Alpha story',
              color: 'BLUE',
              description: 'Original description',
            },
            {
              id: 'opt_beta',
              name: 'Beta story',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const freshProject: Project = {
        ...staleProject,
        story: {
          name: 'Story',
          fieldId: 'fresh_field_id',
          databaseId: 1,
          stories: [
            {
              id: 'opt_alpha',
              name: 'Alpha story',
              color: 'BLUE',
              description: 'Original description',
            },
            {
              id: 'opt_beta',
              name: 'Beta story',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'wms', name: 'workflow' },
        },
      };
      const projectRepository =
        mock<Pick<ProjectRepository, 'updateStoryList' | 'getProject'>>();
      projectRepository.updateStoryList.mockResolvedValue([]);
      projectRepository.getProject.mockResolvedValue(freshProject);
      const response = await handleStoryUpdateDescription(
        {
          ...descriptionContext(staleProject),
          resolveProjectRepository: () => projectRepository,
        },
        {
          pjcode: 'acme',
          storyOptionId: 'opt_alpha',
          description: 'Updated description',
        },
      );
      expect(response.statusCode).toBe(200);
      const [calledProject] = projectRepository.updateStoryList.mock.calls[0];
      expect(calledProject.story?.fieldId).toBe('fresh_field_id');
    });

    it('calls invalidateProject after a successful update', async () => {
      const p = projectWithStoriesToUpdateDescription();
      const invalidateProject = jest.fn();
      const ctx: ConsoleOperationContext = {
        ...descriptionContext(p),
        invalidateProject,
      };
      await handleStoryUpdateDescription(ctx, {
        pjcode: 'acme',
        storyOptionId: 'opt_alpha',
        description: 'New description',
      });
      expect(invalidateProject).toHaveBeenCalledWith('acme');
    });

    it('returns 502 when resolveProjectRepository is null', async () => {
      const response = await handleStoryUpdateDescription(
        contextForProject(projectWithStoriesToUpdateDescription()),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_alpha',
          description: 'New description',
        },
      );
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'project repository is not configured' },
      });
    });

    it('returns 400 when storyOptionId is missing', async () => {
      const response = await handleStoryUpdateDescription(
        descriptionContext(projectWithStoriesToUpdateDescription()),
        { pjcode: 'acme', description: 'New description' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'storyOptionId is required' },
      });
    });

    it('returns 400 when description is not a string', async () => {
      const response = await handleStoryUpdateDescription(
        descriptionContext(projectWithStoriesToUpdateDescription()),
        { pjcode: 'acme', storyOptionId: 'opt_alpha' },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'description is required' },
      });
    });

    it('returns 400 when the project has no story field', async () => {
      const projectWithoutStory: Project = {
        ...projectWithStoriesToUpdateDescription(),
        story: null,
      };
      const response = await handleStoryUpdateDescription(
        descriptionContext(projectWithoutStory),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_alpha',
          description: 'New description',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: { error: 'project does not have a story field' },
      });
    });

    it('returns 400 when the story option is not found', async () => {
      const response = await handleStoryUpdateDescription(
        descriptionContext(projectWithStoriesToUpdateDescription()),
        {
          pjcode: 'acme',
          storyOptionId: 'opt_nonexistent',
          description: 'New description',
        },
      );
      expect(response).toEqual({
        statusCode: 400,
        body: {
          error: 'story option "opt_nonexistent" not found in project',
        },
      });
    });
  });

  describe('handleTimer', () => {
    it('returns 400 when pjcode is missing', () => {
      expect(handleTimer(context, {})).toEqual({
        statusCode: 400,
        body: { error: 'pjcode is required' },
      });
    });

    it('returns 400 when pjcode is not configured', () => {
      expect(handleTimer(context, { pjcode: 'unknown' })).toEqual({
        statusCode: 400,
        body: { error: 'pjcode is not configured' },
      });
    });

    it('returns 502 when consoleDataOutputDir is null', () => {
      const ctx: ConsoleOperationContext = {
        ...context,
        consoleDataOutputDir: null,
      };
      expect(handleTimer(ctx, { pjcode: 'acme', durationSeconds: 60 })).toEqual(
        {
          statusCode: 502,
          body: { error: 'consoleDataOutputDir is not configured' },
        },
      );
    });

    it('returns 400 when durationSeconds is not a positive integer', () => {
      expect(
        handleTimer(context, { pjcode: 'acme', durationSeconds: -1 }),
      ).toEqual({
        statusCode: 400,
        body: { error: 'durationSeconds must be a positive integer' },
      });
      expect(
        handleTimer(context, { pjcode: 'acme', durationSeconds: 0 }),
      ).toEqual({
        statusCode: 400,
        body: { error: 'durationSeconds must be a positive integer' },
      });
      expect(
        handleTimer(context, { pjcode: 'acme', durationSeconds: 1.5 }),
      ).toEqual({
        statusCode: 400,
        body: { error: 'durationSeconds must be a positive integer' },
      });
      expect(handleTimer(context, { pjcode: 'acme' })).toEqual({
        statusCode: 400,
        body: { error: 'durationSeconds must be a positive integer' },
      });
    });

    it('writes timer file and returns 200 when starting a timer', () => {
      const response = handleTimer(context, {
        pjcode: 'acme',
        durationSeconds: 1800,
      });
      expect(response).toEqual({ statusCode: 200, body: { ok: true } });
      const stored = readProjectTimer(baseDir, 'acme');
      expect(stored).not.toBeNull();
      expect(stored?.durationSeconds).toBe(1800);
    });

    it('deletes timer file and returns 200 when stopping a timer', () => {
      handleTimer(context, { pjcode: 'acme', durationSeconds: 1800 });
      const response = handleTimer(context, {
        pjcode: 'acme',
        action: 'stop',
      });
      expect(response).toEqual({ statusCode: 200, body: { ok: true } });
      expect(readProjectTimer(baseDir, 'acme')).toBeNull();
    });
  });

  describe('handleProjectMaxPreparingUpdate', () => {
    let fetchProjectReadmeSpy: jest.SpyInstance;
    let updateProjectV2ReadmeSpy: jest.SpyInstance;

    beforeEach(() => {
      fetchProjectReadmeSpy = jest
        .spyOn(projectConfig, 'fetchProjectReadme')
        .mockResolvedValue('# Project\n');
      updateProjectV2ReadmeSpy = jest
        .spyOn(projectConfig, 'updateProjectV2Readme')
        .mockResolvedValue(undefined);
    });

    afterEach(() => {
      fetchProjectReadmeSpy.mockRestore();
      updateProjectV2ReadmeSpy.mockRestore();
    });

    it('returns 502 when githubToken is null', async () => {
      const response = await handleProjectMaxPreparingUpdate(context, null, {
        pjcode: 'acme',
        maximumPreparingIssuesCount: 3,
      });
      expect(response.statusCode).toBe(502);
    });

    it('returns 200 when maximumPreparingIssuesCount is 0', async () => {
      const response = await handleProjectMaxPreparingUpdate(
        context,
        () => 'token',
        {
          pjcode: 'acme',
          maximumPreparingIssuesCount: 0,
        },
      );
      expect(response.statusCode).toBe(200);
    });

    it('returns 400 when maximumPreparingIssuesCount is a negative integer', async () => {
      const response = await handleProjectMaxPreparingUpdate(
        context,
        () => 'token',
        {
          pjcode: 'acme',
          maximumPreparingIssuesCount: -1,
        },
      );
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when pjcode is not configured', async () => {
      const response = await handleProjectMaxPreparingUpdate(
        context,
        () => 'token',
        {
          pjcode: 'unknown',
          maximumPreparingIssuesCount: 3,
        },
      );
      expect(response.statusCode).toBe(400);
    });

    it('creates README and returns 200 when project has no README', async () => {
      fetchProjectReadmeSpy.mockResolvedValue(null);
      const response = await handleProjectMaxPreparingUpdate(
        context,
        () => 'token',
        {
          pjcode: 'acme',
          maximumPreparingIssuesCount: 3,
        },
      );
      expect(response.statusCode).toBe(200);
      expect(updateProjectV2ReadmeSpy).toHaveBeenCalledWith(
        project.id,
        expect.stringContaining('maximumPreparingIssuesCount'),
        'token',
      );
    });

    it('returns 502 when updateProjectV2Readme throws', async () => {
      updateProjectV2ReadmeSpy.mockRejectedValue(new Error('update failed'));
      const response = await handleProjectMaxPreparingUpdate(
        context,
        () => 'token',
        {
          pjcode: 'acme',
          maximumPreparingIssuesCount: 3,
        },
      );
      expect(response.statusCode).toBe(502);
    });

    it('returns 502 and does not update the README when the README read throws', async () => {
      fetchProjectReadmeSpy.mockRejectedValue(
        new Error('GraphQL request failed: HTTP 403'),
      );
      const response = await handleProjectMaxPreparingUpdate(
        context,
        () => 'token',
        { pjcode: 'acme', maximumPreparingIssuesCount: 3 },
      );
      expect(response).toEqual({
        statusCode: 502,
        body: { error: 'GraphQL request failed: HTTP 403' },
      });
      expect(updateProjectV2ReadmeSpy).not.toHaveBeenCalled();
    });

    it('returns 502 and does not update the README when the existing README config is not valid YAML', async () => {
      fetchProjectReadmeSpy.mockResolvedValue(
        '# P\n<details>\n<summary>config</summary>\ninvalid: [unclosed\n</details>\n',
      );
      const response = await handleProjectMaxPreparingUpdate(
        context,
        () => 'token',
        { pjcode: 'acme', maximumPreparingIssuesCount: 3 },
      );
      expect(response.statusCode).toBe(502);
      expect(updateProjectV2ReadmeSpy).not.toHaveBeenCalled();
    });

    it('returns 200 and updates the README on success', async () => {
      const response = await handleProjectMaxPreparingUpdate(
        context,
        (owner: string) => (owner === 'acme' ? 'gh-token' : 'default'),
        { pjcode: 'acme', maximumPreparingIssuesCount: 5 },
      );
      expect(response.statusCode).toBe(200);
      expect(fetchProjectReadmeSpy).toHaveBeenCalledWith(
        project.url,
        'gh-token',
      );
      expect(updateProjectV2ReadmeSpy).toHaveBeenCalledWith(
        project.id,
        expect.stringContaining('maximumPreparingIssuesCount'),
        'gh-token',
      );
    });

    it('resolves github token using the project organization owner', async () => {
      const exampleOrgProject: Project = {
        ...mock<Project>(),
        id: 'PVT_meta',
        url: 'https://github.com/orgs/example-org/projects/1',
        status: project.status,
        story: project.story,
      };
      const metaContext: ConsoleOperationContext = {
        resolveIssueRepository: () => issueRepository,
        resolveProject: async (pjcode: string) =>
          pjcode === 'acme' ? { pjcode, project: exampleOrgProject } : null,
        isPjcodeConfigured: (pjcode: string) => pjcode === 'acme',
        isRepositoryConfigured: () => true,
        consoleDataOutputDir: baseDir,
        issueAttachmentRepository: null,
        resolveProjectRepository: null,
        invalidateProject: null,
        updateProjectCacheEntry: null,
        patchItemIntoQueuedTab: null,
        resolveWorkflowProjectBinding: null,
        workflowRepositoryNameWithOwner: null,
      };
      const tokenResolver = jest.fn((owner: string) =>
        owner === 'example-org' ? 'example-org-token' : 'other-token',
      );
      const response = await handleProjectMaxPreparingUpdate(
        metaContext,
        tokenResolver,
        { pjcode: 'acme', maximumPreparingIssuesCount: 2 },
      );
      expect(response.statusCode).toBe(200);
      expect(tokenResolver).toHaveBeenCalledWith('example-org');
      expect(fetchProjectReadmeSpy).toHaveBeenCalledWith(
        exampleOrgProject.url,
        'example-org-token',
      );
      expect(updateProjectV2ReadmeSpy).toHaveBeenCalledWith(
        exampleOrgProject.id,
        expect.stringContaining('maximumPreparingIssuesCount'),
        'example-org-token',
      );
    });
  });

  describe('handleCreateWorkflowIssue', () => {
    beforeEach(() => {
      issueRepository.createNewIssue.mockResolvedValue(7);
    });

    it.each([
      'Owner/a/issues/1/../../../../Other/Repo',
      'a/b/c',
      '/b',
      'a/',
      'a b/c',
      'a/b?x',
      '',
    ])(
      'returns 400 and does not create an issue for malformed nameWithOwner %s',
      async (nameWithOwner) => {
        const response = await handleCreateWorkflowIssue(
          issueRepository,
          { nameWithOwner, title: 'New workflow issue' },
          () => true,
        );

        expect(response.statusCode).toBe(400);
        expect(issueRepository.createNewIssue).not.toHaveBeenCalled();
      },
    );

    it('creates an issue in the specified repository and returns its URL', async () => {
      const response = await handleCreateWorkflowIssue(
        issueRepository,
        {
          nameWithOwner: 'HiromiShikata/test-secretary-repo',
          title: 'Fix the workflow pipeline',
        },
        () => true,
      );
      expect(response.statusCode).toBe(200);
      expect(response.body).toMatchObject({
        ok: true,
        issueUrl:
          'https://github.com/HiromiShikata/test-secretary-repo/issues/7',
      });
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'HiromiShikata',
        'test-secretary-repo',
        'Fix the workflow pipeline',
        '',
        [],
        [],
      );
    });

    it('trims the title before creating the issue', async () => {
      await handleCreateWorkflowIssue(
        issueRepository,
        {
          nameWithOwner: 'HiromiShikata/test-secretary-repo',
          title: '  Trimmed title  ',
        },
        () => true,
      );
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'HiromiShikata',
        'test-secretary-repo',
        'Trimmed title',
        '',
        [],
        [],
      );
    });

    it('returns 400 when nameWithOwner is missing', async () => {
      const response = await handleCreateWorkflowIssue(
        issueRepository,
        {
          title: 'Some title',
        },
        () => true,
      );
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when title is missing', async () => {
      const response = await handleCreateWorkflowIssue(
        issueRepository,
        {
          nameWithOwner: 'HiromiShikata/test-secretary-repo',
        },
        () => true,
      );
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when nameWithOwner has no slash', async () => {
      const response = await handleCreateWorkflowIssue(
        issueRepository,
        {
          nameWithOwner: 'invalid',
          title: 'Some title',
        },
        () => true,
      );
      expect(response.statusCode).toBe(400);
    });

    it('uses empty body when body field is absent', async () => {
      await handleCreateWorkflowIssue(
        issueRepository,
        {
          nameWithOwner: 'HiromiShikata/test-secretary-repo',
          title: 'Fix the workflow pipeline',
        },
        () => true,
      );
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'HiromiShikata',
        'test-secretary-repo',
        'Fix the workflow pipeline',
        '',
        [],
        [],
      );
    });

    it('creates issue with the body field directly when body is provided, without double-quoting', async () => {
      const preFormattedBody =
        'https://github.com/owner/repo/issues/1\n\nSource issue title\n\n\n\n\n\n> Line one of the comment.\n> Line two of the comment.';
      const response = await handleCreateWorkflowIssue(
        issueRepository,
        {
          nameWithOwner: 'HiromiShikata/test-secretary-repo',
          title: 'Fix the workflow pipeline',
          body: preFormattedBody,
        },
        () => true,
      );
      expect(response.statusCode).toBe(200);
      expect(issueRepository.createNewIssue).toHaveBeenCalledWith(
        'HiromiShikata',
        'test-secretary-repo',
        'Fix the workflow pipeline',
        preFormattedBody,
        [],
        [],
      );
    });
  });

  describe('handleIssueRename', () => {
    it('captures the console cached title as ownerSeen when the rename is queued', async () => {
      const issueUrl = 'https://github.com/o/r/issues/42';
      const issueToRename: Issue = {
        ...issue,
        url: issueUrl,
        title: 'Cached title',
      };
      const queuedItems: RateLimitQueuedWrite[] = [];
      const queue: RateLimitWriteQueue = {
        append: (item) => queuedItems.push(item),
        list: () => queuedItems,
        update: () => undefined,
        remove: () => undefined,
        deadLetter: () => undefined,
      };
      issueRepository.getIssueByUrl.mockResolvedValue(issueToRename);
      issueRepository.getIssueByUrlForWritePreRead.mockImplementation(
        async (url) => {
          await issueRepository.getIssueByUrl(url);
          return issueToRename;
        },
      );
      issueRepository.updateIssueTitle.mockRejectedValue(
        new GitHubRateLimitError('rate limited', '2026-09-05T15:20:00.000Z'),
      );
      const queuedRepository = wrapWithRateLimitWriteQueue({
        target: issueRepository,
        methodNames: ['updateIssueTitle'],
        tokenKey: issueUrl,
        queue,
        now: () => new Date('2026-09-05T15:19:00.000Z'),
        log: () => undefined,
      });

      await handleIssueRename(
        { ...context, resolveIssueRepository: () => queuedRepository },
        { issueUrl, newTitle: 'New title' },
      );

      expect(queuedItems[0]).toEqual(
        expect.objectContaining({ ownerSeen: { title: 'Cached title' } }),
      );
    });

    it('renames the issue and returns 200', async () => {
      const issueToRename: Issue = {
        ...issue,
        url: 'https://github.com/o/r/issues/42',
        title: 'Old title',
      };
      issueRepository.getIssueByUrl.mockResolvedValue(issueToRename);
      issueRepository.getIssueByUrlForWritePreRead.mockImplementation(
        async (url) => {
          await issueRepository.getIssueByUrl(url);
          return issueToRename;
        },
      );
      issueRepository.updateIssueTitle.mockResolvedValue(undefined);
      const response = await handleIssueRename(context, {
        issueUrl: 'https://github.com/o/r/issues/42',
        newTitle: 'New title',
      });
      expect(issueRepository.getIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/42',
      );
      expect(issueRepository.updateIssueTitle).toHaveBeenCalledWith(
        issueToRename,
        'New title',
      );
      expect(issueRepository.updateIssue).not.toHaveBeenCalled();
      expect(response.statusCode).toBe(200);
    });

    it('returns 404 when the issue is not found', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue(null);
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(null);
      const response = await handleIssueRename(context, {
        issueUrl: 'https://github.com/o/r/issues/42',
        newTitle: 'New title',
      });
      expect(response.statusCode).toBe(404);
    });

    it('returns 400 when issueUrl is missing', async () => {
      const response = await handleIssueRename(context, {
        newTitle: 'New title',
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when newTitle is missing', async () => {
      const response = await handleIssueRename(context, {
        issueUrl: 'https://github.com/o/r/issues/42',
      });
      expect(response.statusCode).toBe(400);
    });

    it('propagates an error from updateIssueTitle (resulting in 502 from webServer)', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/42',
        title: 'Old title',
      });
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/42',
        title: 'Old title',
      });
      issueRepository.updateIssueTitle.mockRejectedValue(
        new Error('API failure'),
      );
      await expect(
        handleIssueRename(context, {
          issueUrl: 'https://github.com/o/r/issues/42',
          newTitle: 'New title',
        }),
      ).rejects.toThrow('API failure');
    });
  });

  describe('handleIssueBodyUpdate', () => {
    it('updates the issue body and returns 200', async () => {
      const issueToUpdate: Issue = {
        ...issue,
        url: 'https://github.com/o/r/issues/42',
        org: 'o',
        repo: 'r',
        number: 42,
        body: 'Old body',
      };
      issueRepository.getIssueByUrl.mockResolvedValue(issueToUpdate);
      issueRepository.getIssueByUrlForWritePreRead.mockImplementation(
        async (url) => {
          await issueRepository.getIssueByUrl(url);
          return issueToUpdate;
        },
      );
      issueRepository.updateIssueBody.mockResolvedValue(undefined);
      const response = await handleIssueBodyUpdate(context, {
        issueUrl: 'https://github.com/o/r/issues/42',
        body: '- [x] New body',
      });
      expect(issueRepository.getIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/42',
      );
      expect(issueRepository.updateIssueBody).toHaveBeenCalledWith(
        issueToUpdate,
        '- [x] New body',
      );
      expect(response.statusCode).toBe(200);
    });

    it('returns 404 when the issue is not found', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue(null);
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(null);
      const response = await handleIssueBodyUpdate(context, {
        issueUrl: 'https://github.com/o/r/issues/42',
        body: '- [x] New body',
      });
      expect(response.statusCode).toBe(404);
    });

    it('returns 400 when issueUrl is missing', async () => {
      const response = await handleIssueBodyUpdate(context, {
        body: '- [x] New body',
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when body is missing', async () => {
      const response = await handleIssueBodyUpdate(context, {
        issueUrl: 'https://github.com/o/r/issues/42',
      });
      expect(response.statusCode).toBe(400);
    });

    it('propagates an error from updateIssueBody (resulting in 502 from webServer)', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/42',
      });
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/42',
      });
      issueRepository.updateIssueBody.mockRejectedValue(
        new Error('API failure'),
      );
      await expect(
        handleIssueBodyUpdate(context, {
          issueUrl: 'https://github.com/o/r/issues/42',
          body: '- [x] New body',
        }),
      ).rejects.toThrow('API failure');
    });
  });

  describe('handleIssueCommentBodyUpdate', () => {
    it('updates an issue body immediately with a pending image and replaces only that line after restart', async () => {
      const directory = await fs.promises.mkdtemp(
        path.join(os.tmpdir(), 'console-issue-body-pending-'),
      );
      let resolveUpload!: (results: IssueAttachmentUploadResult[]) => void;
      const uploadAttachment = jest.fn(
        () =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      );
      const attachmentOutbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const issueUrl = 'https://github.com/o/r/issues/42';
      const issueForBody = {
        ...issue,
        org: 'o',
        repo: 'r',
        number: 42,
        url: issueUrl,
        body: 'old body',
      };
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(
        issueForBody,
      );
      try {
        const stored = await attachmentOutbox.storeUpload(
          {
            issueOrPullRequestUrl: issueUrl,
            fileName: 'image.png',
            content: new Uint8Array([1, 2, 3]),
          },
          uploadAttachment,
        );
        const pendingBody = `before\n${stored.markdown}\nafter`;
        const currentBody = `${pendingBody}\nsomeone edited this on GitHub`;
        issueRepository.getIssueByUrl.mockImplementation(
          async (_url, options) =>
            options?.bypassCache
              ? { ...issueForBody, body: currentBody }
              : issueForBody,
        );
        const response = await handleIssueBodyUpdate(
          { ...context, attachmentOutbox },
          { issueUrl, body: pendingBody },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateIssueBody).toHaveBeenCalledWith(
          issueForBody,
          pendingBody,
        );

        resolveUpload([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image](https://github.com/user-attachments/image)',
          },
        ]);
        await waitForPersistedAttachmentMarkdown(
          directory,
          '![image](https://github.com/user-attachments/image)',
        );
        const restarted = new ConsoleAttachmentOutbox({ directory });
        await restarted.processDue({
          uploadAttachment,
          executeWrite: async (requestPath, body) => {
            if (requestPath !== '/api/issuebody')
              throw new Error(`unexpected request path: ${requestPath}`);
            return handleIssueBodyUpdate(
              { ...context, attachmentOutbox: restarted },
              body,
            );
          },
        });
        expect(issueRepository.updateIssueBody).toHaveBeenCalledWith(
          issueForBody,
          'before\n![image](https://github.com/user-attachments/image)\nafter\nsomeone edited this on GitHub',
        );
        expect(issueRepository.updateIssueBody).toHaveBeenCalledTimes(2);
      } finally {
        resolveUpload([]);
        await fs.promises.rm(directory, { recursive: true, force: true });
      }
    });

    it('rewrites an already-posted placeholder comment when the item comments read endpoint is opened', async () => {
      const directory = await fs.promises.mkdtemp(
        path.join(os.tmpdir(), 'console-read-comment-rewrite-'),
      );
      const issueUrl = 'https://github.com/o/r/issues/42';
      const githubMarkdown =
        '![image.png](https://github.com/user-attachments/assets/42)';
      const accessToken = 'read-comment-rewrite-token';
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const uploadAttachment = jest.fn().mockResolvedValue([
        {
          fileName: 'image.png',
          status: 'uploaded' as const,
          markdown: githubMarkdown,
        },
      ]);
      try {
        await outbox.storeUpload(
          {
            issueOrPullRequestUrl: issueUrl,
            fileName: 'image.png',
            content: new Uint8Array([1, 2, 3]),
          },
          uploadAttachment,
        );
        const [attachmentFile] = await fs.promises.readdir(
          path.join(directory, 'attachments'),
        );
        const attachmentId = attachmentFile.replace(/\.json$/, '');
        const issueComment = {
          id: 8025788129,
          author: 'HiromiShikata',
          body: `See ![image.png](server-attachment:${attachmentId})`,
          createdAt: new Date('2026-12-24T00:00:00.000Z'),
        };
        issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          issueComment,
        ]);
        issueRepository.updateIssueCommentBody.mockResolvedValue(undefined);
        const server = createWebServer({
          accessToken,
          uiDistDir: path.join(baseDir, 'ui-dist'),
          consoleDataOutputDir: baseDir,
          inTmuxDataDir: null,
          dashboardDir: null,
          dashboardDataDir: null,
          dashboardProjectNames: [],
          issueRepository,
          attachmentOutbox: outbox,
          resolveIssueRepository: () => issueRepository,
        });
        await new Promise<void>((resolve) =>
          server.listen(0, '127.0.0.1', resolve),
        );
        try {
          const address = server.address();
          if (address === null || typeof address === 'string') {
            throw new Error('server is not listening on a TCP port');
          }
          await new Promise<void>((resolve, reject) => {
            const request = http.request(
              {
                host: '127.0.0.1',
                port: address.port,
                path: `/api/comments?k=${accessToken}&url=${encodeURIComponent(issueUrl)}`,
                method: 'GET',
              },
              (response) => {
                response.resume();
                response.on('end', resolve);
                response.on('error', reject);
              },
            );
            request.on('error', reject);
            request.end();
          });
        } finally {
          await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          );
        }

        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: issueComment.id },
          `See ${githubMarkdown}`,
        );
        expect(
          issueRepository.updateIssueCommentBody.mock.calls[0]?.[1],
        ).not.toContain(`server-attachment:${attachmentId}`);
      } finally {
        await fs.promises.rm(directory, { recursive: true, force: true });
      }
    });

    it.each([
      {
        name: 'a comment posted before its attachment upload completes',
        commentId: 8025788129,
      },
      {
        name: 'a comment already posted with a server attachment placeholder',
        commentId: 8020787125,
      },
    ])(
      '$name is rewritten to the uploaded GitHub asset URL',
      async ({ commentId }) => {
        const directory = await fs.promises.mkdtemp(
          path.join(os.tmpdir(), 'console-comment-rewrite-'),
        );
        try {
          const outbox = new ConsoleAttachmentOutbox({
            directory,
            inlineUploadWaitMs: 0,
          });
          const uploadAttachment = jest.fn().mockResolvedValue([
            {
              fileName: 'image.png',
              status: 'uploaded' as const,
              markdown:
                '![image.png](https://github.com/user-attachments/image)',
            },
          ]);
          const stored = await outbox.storeUpload(
            {
              issueOrPullRequestUrl: 'https://github.com/o/r/issues/42',
              fileName: 'image.png',
              content: new Uint8Array([1, 2, 3]),
            },
            uploadAttachment,
          );
          await waitForPersistedAttachmentMarkdown(
            directory,
            '![image.png](https://github.com/user-attachments/image)',
          );
          const issueForComment: Issue = {
            ...issue,
            url: 'https://github.com/o/r/issues/42',
            org: 'o',
            repo: 'r',
            number: 42,
          };
          issueRepository.getIssueByUrl.mockResolvedValue(issueForComment);
          issueRepository.updateIssueCommentBody.mockResolvedValue(undefined);
          const rewriteContext = {
            ...context,
            attachmentOutbox: outbox,
          };

          await handleIssueCommentBodyUpdate(rewriteContext, {
            issueUrl: issueForComment.url,
            commentId,
            body: `See ${stored.markdown}`,
          });

          expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
            { org: 'o', repo: 'r', commentId },
            'See ![image.png](https://github.com/user-attachments/image)',
          );
        } finally {
          await fs.promises.rm(directory, { recursive: true, force: true });
        }
      },
    );

    it('updates the issue comment body via org, repo and commentId derived from the issue, and returns 200', async () => {
      const issueForComment: Issue = {
        ...issue,
        url: 'https://github.com/o/r/issues/42',
        org: 'o',
        repo: 'r',
        number: 42,
      };
      issueRepository.getIssueByUrl.mockResolvedValue(issueForComment);
      issueRepository.updateIssueCommentBody.mockResolvedValue(undefined);
      const response = await handleIssueCommentBodyUpdate(context, {
        issueUrl: 'https://github.com/o/r/issues/42',
        commentId: 4242,
        body: '- [x] New comment body',
      });
      expect(issueRepository.getIssueByUrl).toHaveBeenCalledWith(
        'https://github.com/o/r/issues/42',
      );
      expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
        { org: 'o', repo: 'r', commentId: 4242 },
        '- [x] New comment body',
      );
      expect(response.statusCode).toBe(200);
    });

    it('returns 404 when the issue is not found', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue(null);
      const response = await handleIssueCommentBodyUpdate(context, {
        issueUrl: 'https://github.com/o/r/issues/42',
        commentId: 4242,
        body: '- [x] New comment body',
      });
      expect(response.statusCode).toBe(404);
    });

    it('returns 400 when issueUrl is missing', async () => {
      const response = await handleIssueCommentBodyUpdate(context, {
        commentId: 4242,
        body: '- [x] New comment body',
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when commentId is missing', async () => {
      const response = await handleIssueCommentBodyUpdate(context, {
        issueUrl: 'https://github.com/o/r/issues/42',
        body: '- [x] New comment body',
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when body is missing', async () => {
      const response = await handleIssueCommentBodyUpdate(context, {
        issueUrl: 'https://github.com/o/r/issues/42',
        commentId: 4242,
      });
      expect(response.statusCode).toBe(400);
    });

    it('propagates an error from updateIssueCommentBody (resulting in 502 from webServer)', async () => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/42',
        org: 'o',
        repo: 'r',
      });
      issueRepository.updateIssueCommentBody.mockRejectedValue(
        new Error('API failure'),
      );
      await expect(
        handleIssueCommentBodyUpdate(context, {
          issueUrl: 'https://github.com/o/r/issues/42',
          commentId: 4242,
          body: '- [x] New comment body',
        }),
      ).rejects.toThrow('API failure');
    });
  });

  describe('handleIssueBodyUpdate attachment registration', () => {
    it('updates the body and logs when a later attachment update cannot be registered', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-issue-body-registration-'),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const errorLog = jest.spyOn(console, 'error').mockImplementation();
      const issueUrl = 'https://github.com/o/r/issues/42';
      const issueForBody = {
        ...issue,
        org: 'o',
        repo: 'r',
        number: 42,
        url: issueUrl,
      };
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(
        issueForBody,
      );
      jest
        .spyOn(outbox, 'deferWrite')
        .mockRejectedValue(new Error('disk full'));
      try {
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: issueUrl,
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          jest.fn(
            () => new Promise<IssueAttachmentUploadResult[]>(() => undefined),
          ),
        );
        const response = await handleIssueBodyUpdate(
          { ...context, attachmentOutbox: outbox },
          { issueUrl, body: stored.markdown },
        );
        expect(response.statusCode).toBe(200);
        expect(errorLog).toHaveBeenCalledWith(
          '[console-operation-api] failed to register a deferred attachment update:',
          expect.anything(),
          expect.any(Error),
        );
      } finally {
        errorLog.mockRestore();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('posts an already uploaded image markdown without the pending line', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-issue-body-uploaded-'),
      );
      const issueUrl = 'https://github.com/o/r/issues/42';
      const issueForBody = {
        ...issue,
        org: 'o',
        repo: 'r',
        number: 42,
        url: issueUrl,
      };
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue(
        issueForBody,
      );
      const markdown =
        '![image.png](https://github.com/user-attachments/image)';
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      try {
        const stored = await outbox.storeUpload(
          {
            issueOrPullRequestUrl: issueUrl,
            fileName: 'image.png',
            content: new Uint8Array([1]),
          },
          jest
            .fn()
            .mockResolvedValue([
              { fileName: 'image.png', status: 'uploaded' as const, markdown },
            ]),
        );
        await waitForPersistedAttachmentMarkdown(directory, markdown);
        const response = await handleIssueBodyUpdate(
          { ...context, attachmentOutbox: outbox },
          { issueUrl, body: stored.markdown },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.updateIssueBody).toHaveBeenCalledWith(
          issueForBody,
          markdown,
        );
        expect(
          issueRepository.updateIssueBody.mock.calls[0]?.[1],
        ).not.toContain('attachment upload pending');
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });
  });

  describe('review binding for approve and merge', () => {
    it('RED rejects approve_and_merge for a pull request not linked to the project item before approving or merging', async () => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_review_binding',
            url: 'https://github.com/o/r/issues/1',
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
        {
          url: 'https://github.com/o/r/pull/1',
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/99',
        projectItemId: 'PVTI_review_binding',
      });

      expect(response.statusCode).toBe(403);
      expect(issueRepository.approvePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.mergePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });
  });

  describe('error paths for triage and intmux bindings', () => {
    it('RED propagates a triage lookup failure without writing', async () => {
      const error = new Error('github unavailable');
      issueRepository.getAllIssues.mockRejectedValueOnce(error);

      await expect(
        handleTriage(context, {
          pjcode: 'acme',
          action: 'close',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_triage_error',
        }),
      ).rejects.toThrow('github unavailable');
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('RED propagates an intmux lookup failure without writing', async () => {
      const error = new Error('github unavailable');
      issueRepository.getAllIssues.mockRejectedValueOnce(error);

      await expect(
        handleIntmux(context, {
          pjcode: 'acme',
          action: 'set_intmux',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_intmux_error',
        }),
      ).rejects.toThrow('github unavailable');
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('RED rejects an intmux URL mismatch without writing', async () => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_intmux_mismatch',
            url: 'https://github.com/o/r/issues/2',
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });

      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_intmux_mismatch',
      });

      expect(response.statusCode).toBe(403);
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('PIN keeps intmux success for a matching URL', async () => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          {
            ...issue,
            itemId: 'PVTI_intmux_matching',
            url: 'https://github.com/o/r/issues/1',
            isPr: false,
          },
        ],
        project,
        cacheUsed: false,
      });

      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_intmux_matching',
      });

      expect(response.statusCode).toBe(200);
    });
  });

  describe('memoized item lookup refresh', () => {
    const projectItem = (itemId: string, url: string, isPr = false): Issue => ({
      ...issue,
      itemId,
      url,
      isPr,
    });

    it('RED refreshes the project item lookup for intmux and writes after finding the item', async () => {
      issueRepository.getAllIssues
        .mockResolvedValueOnce({ issues: [], project, cacheUsed: true })
        .mockResolvedValueOnce({
          issues: [
            projectItem(
              'PVTI_intmux_refresh',
              'https://github.com/o/r/issues/1',
            ),
          ],
          project,
          cacheUsed: false,
        });

      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_intmux_refresh',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStatus).toHaveBeenCalled();
      expect(issueRepository.getAllIssues).toHaveBeenNthCalledWith(
        2,
        project.id,
        {
          refresh: true,
        },
      );
    });

    it('RED refreshes the project item lookup for review and writes after finding a linked item', async () => {
      issueRepository.getAllIssues
        .mockResolvedValueOnce({ issues: [], project, cacheUsed: true })
        .mockResolvedValueOnce({
          issues: [
            projectItem(
              'PVTI_review_refresh',
              'https://github.com/o/r/issues/1',
            ),
          ],
          project,
          cacheUsed: false,
        });
      issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
        {
          url: 'https://github.com/o/r/pull/1',
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'approve_and_merge',
        prUrl: 'https://github.com/o/r/pull/1',
        projectItemId: 'PVTI_review_refresh',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.getAllIssues).toHaveBeenNthCalledWith(
        2,
        project.id,
        {
          refresh: true,
        },
      );
    });

    it('RED rejects intmux when the item is absent after the refresh and does not write', async () => {
      issueRepository.getAllIssues
        .mockResolvedValueOnce({ issues: [], project, cacheUsed: true })
        .mockResolvedValueOnce({ issues: [], project, cacheUsed: false });

      const response = await handleIntmux(context, {
        pjcode: 'acme',
        action: 'set_intmux',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_intmux_still_missing',
      });

      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });
  });

  describe('unbound write paths require a configured repository', () => {
    const projectWithDependedField: Project = {
      ...project,
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL',
        fieldId: 'dependedField',
      },
    };
    const projectWithCreateIssueStory: Project = {
      ...project,
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'workflow_story',
            name: 'workflow',
            color: 'BLUE',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    };
    const createIssueBody = {
      actionId: 'action-26',
      pjcode: 'acme',
      title: 'Task',
      body: 'Task body',
      storyName: 'workflow',
      nameWithOwner: 'o/r',
    };
    const createWorkflowIssueBody = {
      nameWithOwner: 'o/r',
      title: 'Workflow task',
    };
    const runWorkflowIssue = (
      body: Record<string, unknown>,
      isRepositoryConfigured: ConsoleOperationContext['isRepositoryConfigured'],
    ): Promise<{ statusCode: number; body: unknown }> =>
      handleCreateWorkflowIssue(issueRepository, body, isRepositoryConfigured);
    const cases = [
      {
        name: 'comment',
        handler: (
          nextContext: ConsoleOperationContext,
          body: Record<string, unknown>,
        ) => handleComment(nextContext, body),
        body: {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          body: 'comment',
        },
        writeMethod: 'createCommentByUrl',
        invokeWrite: () => issueRepository.createCommentByUrl,
      },
      {
        name: 'review comment',
        handler: (
          nextContext: ConsoleOperationContext,
          body: Record<string, unknown>,
        ) => handleReviewComment(nextContext, body),
        body: {
          pjcode: 'acme',
          url: 'https://github.com/o/r/pull/1',
          path: 'src/index.ts',
          line: 1,
          side: 'RIGHT',
          body: 'comment',
        },
        writeMethod: 'createPullRequestReviewComment',
        invokeWrite: () => issueRepository.createPullRequestReviewComment,
      },
      {
        name: 'attachment upload',
        handler: (
          nextContext: ConsoleOperationContext,
          body: Record<string, unknown>,
        ) => handleAttachmentUpload(nextContext, body),
        body: {
          pjcode: 'acme',
          url: 'https://github.com/o/r/issues/1',
          fileName: 'shot.png',
          contentBase64: 'AAEC',
        },
        writeMethod: 'uploadAttachment',
        invokeWrite: () => attachmentUpload,
      },
      {
        name: 'delete all comments',
        handler: (
          nextContext: ConsoleOperationContext,
          body: Record<string, unknown>,
        ) => handleDeleteAllComments(nextContext, body),
        body: { issueUrl: 'https://github.com/o/r/issues/1' },
        writeMethod: 'deleteAllCommentsByUrl',
        invokeWrite: () => issueRepository.deleteAllCommentsByUrl,
      },
      {
        name: 'issue rename',
        handler: (
          nextContext: ConsoleOperationContext,
          body: Record<string, unknown>,
        ) => handleIssueRename(nextContext, body),
        body: {
          issueUrl: 'https://github.com/o/r/issues/1',
          newTitle: 'New title',
        },
        writeMethod: 'updateIssue',
        invokeWrite: () => issueRepository.updateIssue,
      },
      {
        name: 'issue body update',
        handler: (
          nextContext: ConsoleOperationContext,
          body: Record<string, unknown>,
        ) => handleIssueBodyUpdate(nextContext, body),
        body: {
          issueUrl: 'https://github.com/o/r/issues/1',
          body: 'New body',
        },
        writeMethod: 'updateIssueBody',
        invokeWrite: () => issueRepository.updateIssueBody,
      },
      {
        name: 'issue comment body update',
        handler: (
          nextContext: ConsoleOperationContext,
          body: Record<string, unknown>,
        ) => handleIssueCommentBodyUpdate(nextContext, body),
        body: {
          issueUrl: 'https://github.com/o/r/issues/1',
          commentId: 1,
          body: 'New comment body',
        },
        writeMethod: 'updateIssueCommentBody',
        invokeWrite: () => issueRepository.updateIssueCommentBody,
      },
      {
        name: 'append depended issue URL',
        handler: (
          nextContext: ConsoleOperationContext,
          body: Record<string, unknown>,
        ) => handleSetDependedIssueUrl(nextContext, body),
        body: {
          pjcode: 'acme',
          issueUrl: 'https://github.com/o/r/issues/1',
          dependedIssueUrl: 'https://github.com/o/r/issues/2',
        },
        writeMethod: 'setDependedIssueUrl',
        invokeWrite: () => issueRepository.setDependedIssueUrl,
      },
      {
        name: 'create issue',
        handler: (
          nextContext: ConsoleOperationContext,
          body: Record<string, unknown>,
        ) => handleCreateIssue(nextContext, body),
        body: createIssueBody,
        writeMethod: 'createNewIssue',
        invokeWrite: () => issueRepository.createNewIssue,
      },
      {
        name: 'create workflow issue',
        handler: (
          nextContext: ConsoleOperationContext,
          body: Record<string, unknown>,
        ) => runWorkflowIssue(body, nextContext.isRepositoryConfigured),
        body: createWorkflowIssueBody,
        writeMethod: 'createNewIssue',
        invokeWrite: () => issueRepository.createNewIssue,
      },
    ] as const;
    const attachmentUpload = jest.fn(
      async () => '![shot](https://github.com/user-attachments/assets/abc)',
    );

    const contextForCase = (
      testCase: (typeof cases)[number],
      isRepositoryConfigured: ConsoleOperationContext['isRepositoryConfigured'],
    ): ConsoleOperationContext => ({
      ...contextForProject(
        testCase.name === 'append depended issue URL'
          ? projectWithDependedField
          : testCase.name === 'create issue'
            ? projectWithCreateIssueStory
            : project,
      ),
      isRepositoryConfigured,
      resolveProjectRepository:
        testCase.name === 'create issue'
          ? () => ({
              getProject: jest
                .fn()
                .mockResolvedValue(projectWithCreateIssueStory),
              updateStoryList: jest.fn(),
            })
          : context.resolveProjectRepository,
      issueAttachmentRepository:
        testCase.name === 'attachment upload'
          ? { uploadAttachment: attachmentUpload }
          : context.issueAttachmentRepository,
    });

    beforeEach(() => {
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/1',
        org: 'o',
        repo: 'r',
        number: 1,
      });
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/1',
        org: 'o',
        repo: 'r',
        number: 1,
      });
      issueRepository.createNewIssue.mockResolvedValue(42);
      issueRepository.setDependedIssueUrl.mockResolvedValue(undefined);
      attachmentUpload.mockClear();
    });

    it.each(cases)(
      'RED returns 403 and does not call $writeMethod when the repository is unconfigured',
      async (testCase) => {
        const response = await testCase.handler(
          contextForCase(testCase, () => false),
          testCase.body,
        );

        expect(response.statusCode).toBe(403);
        expect(hasErrorMessage(response.body)).toBe(true);
        expect(testCase.invokeWrite()).not.toHaveBeenCalled();
      },
    );

    it.each(cases)(
      'PIN returns the existing success status for $name when the repository is configured',
      async (testCase) => {
        const response = await testCase.handler(
          contextForCase(testCase, () => true),
          testCase.body,
        );

        expect(response.statusCode).toBe(200);
      },
    );

    it.each(cases)(
      'RED returns 403 and does not call $writeMethod when the repository configuration is null',
      async (testCase) => {
        const response = await testCase.handler(
          contextForCase(testCase, null),
          testCase.body,
        );

        expect(response.statusCode).toBe(403);
        expect(hasErrorMessage(response.body)).toBe(true);
        expect(testCase.invokeWrite()).not.toHaveBeenCalled();
      },
    );
  });

  describe('depended issue append repository gate ordering', () => {
    const dependedIssueProject: Project = {
      ...project,
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL',
        fieldId: 'dependedField',
      },
    };
    const dependedIssueBody = {
      pjcode: 'acme',
      issueUrl: 'https://github.com/o/r/issues/1',
      dependedIssueUrl: 'https://github.com/o/r/issues/2',
    };

    it('rejects the depended issue append for an unconfigured repository before resolving the project', async () => {
      const resolveProject = jest.fn(context.resolveProject);
      issueRepository.setDependedIssueUrl.mockClear();

      const response = await handleSetDependedIssueUrl(
        {
          ...contextForProject(dependedIssueProject),
          isRepositoryConfigured: () => false,
          resolveProject,
        },
        dependedIssueBody,
      );

      expect(response.statusCode).toBe(403);
      expect(resolveProject).not.toHaveBeenCalled();
      expect(issueRepository.setDependedIssueUrl).not.toHaveBeenCalled();
    });

    it('accepts the depended issue append for a configured repository', async () => {
      issueRepository.setDependedIssueUrl.mockClear();
      issueRepository.setDependedIssueUrl.mockResolvedValue(undefined);

      const response = await handleSetDependedIssueUrl(
        {
          ...contextForProject(dependedIssueProject),
          isRepositoryConfigured: () => true,
        },
        dependedIssueBody,
      );

      expect(response.statusCode).toBe(200);
      expect(issueRepository.setDependedIssueUrl).toHaveBeenCalledTimes(1);
    });
  });

  describe('review issue URL binding', () => {
    it('PIN closes a pull request for review when issueUrl is the project item url', async () => {
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [
          projectItemFor(
            'PVTI_review_close_issue_url',
            'https://github.com/o/r/issues/1',
            false,
          ),
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
        {
          url: 'https://github.com/o/r/pull/1',
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/o/r/pull/1',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_review_close_issue_url',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
    });

    it('RED rejects a review close whose issueUrl is not the project item url before closing', async () => {
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [
          projectItemFor(
            'PVTI_review_close_issue_url_mismatch',
            'https://github.com/o/r/issues/1',
            false,
          ),
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
        {
          url: 'https://github.com/o/r/pull/1',
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'close',
        prUrl: 'https://github.com/o/r/pull/1',
        issueUrl: 'https://github.com/o/r/issues/99',
        projectItemId: 'PVTI_review_close_issue_url_mismatch',
      });

      expect(response.statusCode).toBe(403);
      expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('RED rejects a review unnecessary whose issueUrl is not the project item url before closing', async () => {
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [
          projectItemFor(
            'PVTI_review_unnecessary_issue_url_mismatch',
            'https://github.com/o/r/issues/1',
            false,
          ),
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
        {
          url: 'https://github.com/o/r/pull/1',
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'unnecessary',
        prUrl: 'https://github.com/o/r/pull/1',
        issueUrl: 'https://github.com/o/r/issues/99',
        projectItemId: 'PVTI_review_unnecessary_issue_url_mismatch',
        commentBody: 'unnecessary',
        issueCommentBody: 'do not recreate',
      });

      expect(response.statusCode).toBe(403);
      expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.updateLabels).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('PIN marks a pull request unnecessary when issueUrl is the project item url', async () => {
      issueRepository.getAllIssues.mockResolvedValue({
        issues: [
          projectItemFor(
            'PVTI_review_unnecessary_issue_url',
            'https://github.com/o/r/issues/1',
            false,
          ),
        ],
        project,
        cacheUsed: false,
      });
      issueRepository.findRelatedOpenPRs.mockResolvedValueOnce([
        {
          url: 'https://github.com/o/r/pull/1',
          branchName: null,
          createdAt: new Date(0),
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
        },
      ]);
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/1',
        labels: [],
      });
      issueRepository.getIssueByUrlForWritePreRead.mockResolvedValue({
        ...issue,
        url: 'https://github.com/o/r/issues/1',
        labels: [],
      });

      const response = await handleReview(context, {
        pjcode: 'acme',
        action: 'unnecessary',
        prUrl: 'https://github.com/o/r/pull/1',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_review_unnecessary_issue_url',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.closePullRequest).toHaveBeenCalledWith(
        'https://github.com/o/r/pull/1',
      );
    });
  });

  describe('triage gate and lookup errors', () => {
    const projectItemId = 'PVTI_direct_lookup';
    const issueUrl = 'https://github.com/o/r/issues/1';

    it.each([
      {
        name: 'set_story',
        body: {
          action: 'set_story',
          storyOptionId: 'story_opt_1',
        },
        write: () => issueRepository.updateStory,
      },
      {
        name: 'set_status',
        body: {
          action: 'set_status',
          statusName: 'Todo',
        },
        write: () => issueRepository.updateStatus,
      },
    ])(
      'accepts a $name item found by direct lookup when both lists omit it',
      async ({ body, write }) => {
        issueRepository.getAllIssues
          .mockResolvedValueOnce({ issues: [], project, cacheUsed: true })
          .mockResolvedValueOnce({ issues: [], project, cacheUsed: false });
        issueRepository.getProjectItemById.mockResolvedValue({
          itemId: projectItemId,
          projectId: project.id,
          url: issueUrl,
          isPr: false,
        });

        const response = await handleTriage(context, {
          pjcode: 'acme',
          ...body,
          issueUrl,
          projectItemId,
        });

        expect(response.statusCode).toBe(200);
        expect(write()).toHaveBeenCalled();
      },
    );

    it('finds the matching item by direct lookup before reading the board', async () => {
      issueRepository.getProjectItemById.mockResolvedValue({
        itemId: projectItemId,
        projectId: project.id,
        url: issueUrl,
        isPr: false,
      });

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl,
        projectItemId,
        storyOptionId: 'story_opt_1',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.getAllIssues).not.toHaveBeenCalled();
      expect(issueRepository.getProjectItemById).toHaveBeenCalledWith(
        projectItemId,
      );
      expect(issueRepository.updateStory).toHaveBeenCalled();
    });

    it.each([
      {
        name: 'set_story',
        body: {
          action: 'set_story',
          storyOptionId: 'story_opt_1',
        },
        write: () => issueRepository.updateStory,
      },
      {
        name: 'set_status',
        body: {
          action: 'set_status',
          statusName: 'Todo',
        },
        write: () => issueRepository.updateStatus,
      },
    ])(
      'does not read the board for a $name when direct lookup finds the item in the project',
      async ({ body, write }) => {
        issueRepository.getProjectItemById.mockResolvedValue({
          itemId: projectItemId,
          projectId: project.id,
          url: issueUrl,
          isPr: false,
        });

        const response = await handleTriage(context, {
          pjcode: 'acme',
          ...body,
          issueUrl,
          projectItemId,
        });

        expect(response.statusCode).toBe(200);
        expect(issueRepository.getAllIssues).not.toHaveBeenCalled();
        expect(write()).toHaveBeenCalled();
      },
    );

    it('completes a triage set_status within 2000 ms when the board read never settles', async () => {
      issueRepository.getAllIssues.mockReturnValue(
        new Promise<never>(() => undefined),
      );
      issueRepository.getProjectItemById.mockResolvedValue({
        itemId: projectItemId,
        projectId: project.id,
        url: issueUrl,
        isPr: false,
      });

      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<'timed out'>((resolve) => {
        timer = setTimeout(() => resolve('timed out'), 2000);
      });
      const outcome = await Promise.race([
        handleTriage(context, {
          pjcode: 'acme',
          action: 'set_status',
          issueUrl,
          projectItemId,
          statusName: 'Todo',
        }),
        timedOut,
      ]).finally(() => clearTimeout(timer));

      expect(outcome).not.toBe('timed out');
      expect(outcome).toMatchObject({ statusCode: 200 });
      expect(issueRepository.updateStatus).toHaveBeenCalled();
    });

    it('rethrows a GraphQL rate-limit error from direct lookup without reading the board or writing status', async () => {
      const rateLimitError = new GraphqlRateLimitError(
        'API rate limit exceeded for test-message',
      );
      issueRepository.getProjectItemById.mockRejectedValue(rateLimitError);

      await expect(
        handleTriage(context, {
          pjcode: 'acme',
          action: 'set_status',
          issueUrl,
          projectItemId,
          statusName: 'Todo',
        }),
      ).rejects.toBe(rateLimitError);
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
      expect(issueRepository.getAllIssues).not.toHaveBeenCalled();
    });

    it.each([
      {
        name: 'returns 400 when direct lookup returns null',
        directItem: null,
        expectedStatusCode: 400,
        expectedMessage: `project item "${projectItemId}" not found in project`,
      },
      {
        name: 'returns 400 when direct lookup returns an item from another project',
        directItem: {
          itemId: projectItemId,
          projectId: 'PVT_other',
          url: issueUrl,
          isPr: false,
        },
        expectedStatusCode: 400,
        expectedMessage: `project item "${projectItemId}" not found in project`,
      },
      {
        name: 'returns 403 when direct lookup returns a different URL',
        directItem: {
          itemId: projectItemId,
          projectId: 'PVT_1',
          url: 'https://github.com/o/r/issues/2',
          isPr: false,
        },
        expectedStatusCode: 403,
        expectedMessage: `url "${issueUrl}" is not the url of project item "${projectItemId}"`,
      },
    ])('$name', async ({ directItem, expectedStatusCode, expectedMessage }) => {
      issueRepository.getAllIssues
        .mockResolvedValueOnce({ issues: [], project, cacheUsed: true })
        .mockResolvedValueOnce({ issues: [], project, cacheUsed: false });
      issueRepository.getProjectItemById.mockResolvedValue(directItem);

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_story',
        issueUrl,
        projectItemId,
        storyOptionId: 'story_opt_1',
      });

      expect(response).toEqual({
        statusCode: expectedStatusCode,
        body: { error: expectedMessage },
      });
      expect(issueRepository.updateStory).not.toHaveBeenCalled();
    });

    it('rethrows a direct lookup failure instead of returning a 400 response', async () => {
      const lookupError = new Error('direct lookup unavailable');
      issueRepository.getAllIssues
        .mockResolvedValueOnce({ issues: [], project, cacheUsed: true })
        .mockResolvedValueOnce({ issues: [], project, cacheUsed: false });
      issueRepository.getProjectItemById.mockRejectedValue(lookupError);

      await expect(
        handleTriage(context, {
          pjcode: 'acme',
          action: 'set_story',
          issueUrl,
          projectItemId,
          storyOptionId: 'story_opt_1',
        }),
      ).rejects.toBe(lookupError);
    });

    it.each([
      {
        name: 'set_story',
        body: {
          action: 'set_story',
          storyOptionId: 'story_opt_1',
        },
        write: () => issueRepository.updateStory,
      },
      {
        name: 'set_status',
        body: {
          action: 'set_status',
          statusName: 'Todo',
        },
        write: () => issueRepository.updateStatus,
      },
    ])(
      'rethrows a plain direct lookup failure for a $name when the board omits the item',
      async ({ body, write }) => {
        const lookupError = new Error('direct lookup unavailable');
        issueRepository.getAllIssues
          .mockResolvedValueOnce({ issues: [], project, cacheUsed: true })
          .mockResolvedValueOnce({ issues: [], project, cacheUsed: false });
        issueRepository.getProjectItemById.mockRejectedValue(lookupError);

        await expect(
          handleTriage(context, {
            pjcode: 'acme',
            ...body,
            issueUrl,
            projectItemId,
          }),
        ).rejects.toBe(lookupError);
        expect(write()).not.toHaveBeenCalled();
      },
    );

    it('falls back to the board when a plain direct lookup failure occurs and completes a triage set_status', async () => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [projectItemFor(projectItemId, issueUrl, false)],
        project,
        cacheUsed: false,
      });
      issueRepository.getProjectItemById.mockRejectedValue(
        new Error('direct lookup unavailable'),
      );

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl,
        projectItemId,
        statusName: 'Todo',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStatus).toHaveBeenCalled();
    });

    it('logs a plain direct lookup failure with console.error when the board fallback completes a triage set_status', async () => {
      const lookupError = new Error('direct lookup unavailable');
      const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      try {
        issueRepository.getAllIssues.mockResolvedValueOnce({
          issues: [projectItemFor(projectItemId, issueUrl, false)],
          project,
          cacheUsed: false,
        });
        issueRepository.getProjectItemById.mockRejectedValue(lookupError);

        await handleTriage(context, {
          pjcode: 'acme',
          action: 'set_status',
          issueUrl,
          projectItemId,
          statusName: 'Todo',
        });

        const loggedArgs = consoleError.mock.calls.flat();
        expect(
          loggedArgs.some(
            (arg) =>
              arg === lookupError ||
              (typeof arg === 'string' && arg.includes(lookupError.message)),
          ),
        ).toBe(true);
      } finally {
        consoleError.mockRestore();
      }
    });

    it('RED rejects a triage set_status whose project item is absent after refresh before any write', async () => {
      issueRepository.getAllIssues
        .mockResolvedValueOnce({ issues: [], project, cacheUsed: true })
        .mockResolvedValueOnce({ issues: [], project, cacheUsed: false });

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_triage_set_status_absent',
        statusName: 'Todo',
      });

      expect(response.statusCode).toBe(400);
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('RED rethrows a getAllIssues failure from the triage close binding before writing', async () => {
      issueRepository.getAllIssues.mockRejectedValueOnce(
        new Error('github unavailable'),
      );

      await expect(
        handleTriage(context, {
          pjcode: 'acme',
          action: 'close',
          issueUrl: 'https://github.com/o/r/issues/1',
          projectItemId: 'PVTI_triage_close_lookup_error',
        }),
      ).rejects.toThrow('github unavailable');
      expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('RED rethrows a getAllIssues failure from the review close binding before writing', async () => {
      issueRepository.getAllIssues.mockRejectedValueOnce(
        new Error('github unavailable'),
      );

      await expect(
        handleReview(context, {
          pjcode: 'acme',
          action: 'close',
          prUrl: 'https://github.com/o/r/pull/1',
          projectItemId: 'PVTI_review_close_lookup_error',
        }),
      ).rejects.toThrow('github unavailable');
      expect(issueRepository.closePullRequest).not.toHaveBeenCalled();
    });

    it('PIN accepts a triage set_status when issueUrl is the project item url', async () => {
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [
          projectItemFor(
            'PVTI_triage_set_status_matching',
            'https://github.com/o/r/issues/1',
            false,
          ),
        ],
        project,
        cacheUsed: false,
      });

      const response = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: 'https://github.com/o/r/issues/1',
        projectItemId: 'PVTI_triage_set_status_matching',
        statusName: 'Todo',
      });

      expect(response.statusCode).toBe(200);
      expect(issueRepository.updateStatus).toHaveBeenCalled();
    });
  });
  describe('handleCreateIssue idempotent retry contract', () => {
    afterEach(() => {
      expect(
        issueRepository.listIssuesCreatedSince.mock.calls
          .map(([query]) => query)
          .filter((query) => typeof query.createdNotBeforeMs !== 'number'),
      ).toEqual([]);
    });

    const storyProject = (): Project => ({
      ...project,
      story: {
        name: 'Story',
        fieldId: 'storyField',
        databaseId: 1,
        stories: [
          {
            id: 'story-option',
            name: 'Portal redesign',
            color: 'BLUE',
            description: '',
          },
        ],
        workflowManagementStory: { id: 'wms', name: 'workflow' },
      },
    });

    const createContext = (): ConsoleOperationContext => ({
      ...contextForProject(storyProject()),
      resolveProjectRepository: () => ({
        getProject: jest.fn().mockResolvedValue(storyProject()),
        updateStoryList: jest.fn(),
      }),
    });

    const body = {
      pjcode: 'acme',
      title: 'Retryable task',
      storyName: 'Portal redesign',
      nameWithOwner: 'acme-labs/portal',
      actionId: 'action-123',
    };

    beforeEach(() => {
      issueRepository.createNewIssue.mockResolvedValue(42);
      issueRepository.get.mockResolvedValue({
        ...mock<Issue>(),
        url: 'https://github.com/acme-labs/portal/issues/42',
        itemId: 'PVTI_created',
      });
      issueRepository.addIssueToProject.mockResolvedValue('');
      issueRepository.updateStory.mockResolvedValue(undefined);
      issueRepository.listIssuesCreatedSince.mockResolvedValue([]);
    });

    it('persists the issue URL before a failed post-creation step and resumes that step on retry', async () => {
      issueRepository.addIssueToProject
        .mockRejectedValueOnce(new Error('project unavailable'))
        .mockResolvedValue('');
      issueRepository.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      const retryContext = {
        ...createContext(),
        addIssueToProjectVerifyDelaysMs: [0, 0, 0],
      };

      const first = await handleCreateIssue(retryContext, body);
      const second = await handleCreateIssue(retryContext, body);

      expect(first).toEqual({
        statusCode: 500,
        body: {
          ok: false,
          issueCreated: true,
          issueUrl: 'https://github.com/acme-labs/portal/issues/42',
          failedStep: 'addIssueToProject',
          error: 'project unavailable',
        },
      });
      expect(second).toEqual({
        statusCode: 200,
        body: {
          ok: true,
          issueUrl: 'https://github.com/acme-labs/portal/issues/42',
        },
      });
      expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(2);
    });

    it('returns the completed result for a repeated action without rerunning creation or project setup', async () => {
      const first = await handleCreateIssue(createContext(), body);
      const second = await handleCreateIssue(createContext(), body);

      expect(second).toEqual(first);
      expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      expect(issueRepository.addIssueToProject).toHaveBeenCalledTimes(1);
    });

    it('serializes concurrent requests with the same actionId so creation runs once', async () => {
      let releaseCreate!: () => void;
      const createBarrier = new Promise<void>((resolve) => {
        releaseCreate = resolve;
      });
      issueRepository.createNewIssue.mockImplementation(async () => {
        await createBarrier;
        return 42;
      });

      const firstPromise = handleCreateIssue(createContext(), body);
      const secondPromise = handleCreateIssue(createContext(), body);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await Promise.resolve();
      }
      releaseCreate();
      const [first, second] = await Promise.all([firstPromise, secondPromise]);

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
    });

    const runCreate = async (
      requestBody: typeof body,
      context: ConsoleOperationContext = createContext(),
    ) => {
      jest.useFakeTimers();
      const pending = handleCreateIssue(context, requestBody);
      await jest.runAllTimersAsync();
      return pending;
    };

    afterEach(() => {
      jest.useRealTimers();
    });

    it('keeps a failed creation unknown and pending across retries', async () => {
      issueRepository.createNewIssue.mockRejectedValue(
        new Error('GitHub rejected create'),
      );

      const first = await runCreate(body);
      const second = await runCreate(body);

      expect(first.statusCode).toBe(500);
      expect(hasBooleanIssueCreated(first.body)).toBe(false);
      expect(second.statusCode).toBe(500);
      expect(hasBooleanIssueCreated(second.body)).toBe(false);
      expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalled();
      expect(issueRepository.searchIssue).not.toHaveBeenCalled();
    });

    it('keeps an ambiguous failed creation pending until a later listing finds the issue', async () => {
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
      const issueUrl = 'https://github.com/acme-labs/portal/issues/81';
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: issueUrl,
        itemId: 'PVTI_pending_recovery',
      };
      issueRepository.createNewIssue.mockRejectedValueOnce(
        new Error('response lost'),
      );
      const markedItem = {
        url: issueUrl,
        title: body.title,
        number: '81',
        body: `Task body\n\n<!-- tdpm-create-action-id: ${body.actionId} -->`,
      };
      issueRepository.listIssuesCreatedSince
        .mockRejectedValueOnce(new Error('network unreachable'))
        .mockResolvedValueOnce([markedItem]);
      issueRepository.get.mockResolvedValue(createdIssue);

      const first = await runCreate(body);
      const second = await runCreate(body);

      expect(first.statusCode).toBe(500);
      expect(hasBooleanIssueCreated(first.body)).toBe(false);
      expect(second).toEqual({
        statusCode: 200,
        body: { ok: true, issueUrl },
      });
      expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
    });

    it('does not retry creation while an ambiguous action remains unconfirmed', async () => {
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
      issueRepository.createNewIssue.mockRejectedValue(
        new Error('response lost'),
      );
      issueRepository.listIssuesCreatedSince.mockRejectedValue(
        new Error('network unreachable'),
      );

      const responses = [
        await runCreate(body),
        await runCreate(body),
        await runCreate(body),
      ];

      for (const response of responses) {
        expect(response.statusCode).toBe(500);
        expect(hasBooleanIssueCreated(response.body)).toBe(false);
      }
      expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledTimes(4);
    });

    it('recovers an ambiguous action after recreating the server context', async () => {
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
      const issueUrl = 'https://github.com/acme-labs/portal/issues/82';
      const createdIssue: Issue = {
        ...mock<Issue>(),
        url: issueUrl,
        itemId: 'PVTI_restart_recovery',
      };
      issueRepository.createNewIssue.mockRejectedValueOnce(
        new Error('response lost'),
      );
      const markedItem = {
        url: issueUrl,
        title: body.title,
        number: '82',
        body: `Task body\n\n<!-- tdpm-create-action-id: ${body.actionId} -->`,
      };
      issueRepository.listIssuesCreatedSince
        .mockRejectedValueOnce(new Error('network unreachable'))
        .mockResolvedValueOnce([markedItem]);
      issueRepository.get.mockResolvedValue(createdIssue);

      await runCreate(body);
      const restartedContext = {
        ...createContext(),
        consoleDataOutputDir: baseDir,
      };
      const response = await runCreate(body, restartedContext);

      expect(response).toEqual({
        statusCode: 200,
        body: { ok: true, issueUrl },
      });
      expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(1);
    });

    it('lists an ambiguous creation by the requested title and authenticated creator', async () => {
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([]);
      issueRepository.createNewIssue.mockRejectedValueOnce(
        new Error('response lost'),
      );
      issueRepository.listIssuesCreatedSince.mockResolvedValue([]);

      const response = await runCreate(body);

      expect(response.statusCode).toBe(200);
      expect(issueRepository.searchIssue).not.toHaveBeenCalled();
      expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledTimes(13);
      expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledWith(
        expect.objectContaining({
          creator: 'authenticated-user',
          title: body.title,
        }),
      );
      expect(
        issueRepository.listIssuesCreatedSince.mock.calls.every(
          ([query]) => !('since' in query),
        ),
      ).toBe(true);
      expect(issueRepository.createNewIssue).toHaveBeenCalledTimes(2);
    });

    it('rejects a request without an actionId with 400 before creating or listing', async () => {
      const bodyWithoutActionId = Object.fromEntries(
        Object.entries(body).filter(([key]) => key !== 'actionId'),
      );

      const response = await handleCreateIssue(
        createContext(),
        bodyWithoutActionId,
      );

      expect(response.statusCode).toBe(400);
      expect(issueRepository.createNewIssue).not.toHaveBeenCalled();
      expect(issueRepository.listIssuesCreatedSince).not.toHaveBeenCalled();
    });
  });

  describe('handleTriage close of a daily work issue answered with ok_and_close', () => {
    const workIssueUrl = 'https://github.com/o/r/issues/1';
    const targetUrl = 'https://github.com/o/t/issues/10';
    const listBody = [
      'From: :robot: general (m)',
      '',
      '- 例の「タスク」です。',
      `  - ${targetUrl}`,
      '  - 判断 1: 例の判断 割合が最も高い選択肢は `例の選択肢`（80%）です。',
    ].join('\n');
    const okBody = `ok\n\n${formatConsoleElapsedTimeLine({ openedToActionMs: 1, action: 'ok_and_close' })}`;

    const arrange = (workIssueTitle: string): void => {
      issueRepository.getIssueOrPullRequestState.mockImplementation(
        async (url: string) => ({
          state: url === workIssueUrl ? 'closed' : 'open',
          merged: false,
          isPullRequest: false,
          title: url === workIssueUrl ? workIssueTitle : 'target',
          stateReason: '',
        }),
      );
      issueRepository.getIssueOrPullRequestComments.mockImplementation(
        async (url: string) =>
          url === workIssueUrl
            ? [
                {
                  id: 1,
                  author: 'HiromiShikata',
                  body: listBody,
                  createdAt: new Date('2026-12-09T06:00:00Z'),
                },
                {
                  id: 2,
                  author: 'HiromiShikata',
                  body: okBody,
                  createdAt: new Date('2026-12-09T09:00:00Z'),
                },
              ]
            : [],
      );
      issueRepository.get.mockImplementation(async (url: string) =>
        url === targetUrl
          ? { ...issue, url: targetUrl, status: 'Awaiting Owner' }
          : null,
      );
    };

    const contextWithBindings = (): ConsoleOperationContext => ({
      ...context,
      listProjectBindings: async () => [{ pjcode: 'acme', project }],
    });

    const closeWorkIssue = (ctx: ConsoleOperationContext) =>
      handleTriage(ctx, {
        pjcode: 'acme',
        action: 'close',
        issueUrl: workIssueUrl,
        projectItemId: 'PVTI_h',
      });

    const settleBackgroundWork = async (): Promise<void> => {
      for (let turn = 0; turn < 50; turn += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };

    it('comments on each listed issue with the ok URL and moves it to Awaiting workspace', async () => {
      arrange('20261209作業');
      issueRepository.get
        .mockResolvedValueOnce({
          ...issue,
          url: targetUrl,
          status: 'Awaiting Owner',
        })
        .mockResolvedValueOnce({
          ...issue,
          url: targetUrl,
          status: 'Awaiting workspace',
        });

      const response = await closeWorkIssue(contextWithBindings());
      await settleBackgroundWork();

      expect(response.statusCode).toBe(200);
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        targetUrl,
        expect.stringContaining(`${workIssueUrl}#issuecomment-2`),
      );
      expect(issueRepository.updateStatus).toHaveBeenCalledWith(
        project,
        expect.objectContaining({ url: targetUrl }),
        'status_aw',
      );
    });

    it('does nothing for an issue whose title is not a daily work issue title', async () => {
      arrange('some other issue');

      await closeWorkIssue(contextWithBindings());
      await settleBackgroundWork();

      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('does nothing when the console serves no project bindings', async () => {
      arrange('20261209作業');

      await closeWorkIssue(context);
      await settleBackgroundWork();

      expect(issueRepository.getIssueOrPullRequestState).not.toHaveBeenCalled();
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('still reports the close as successful when the propagation fails', async () => {
      arrange('20261209作業');
      issueRepository.getIssueOrPullRequestComments.mockRejectedValue(
        new Error('rate limited'),
      );
      const errorLog = jest.spyOn(console, 'error').mockImplementation();

      const response = await closeWorkIssue(contextWithBindings());
      await settleBackgroundWork();

      expect(response.statusCode).toBe(200);
      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('bulk ok approval propagation failed'),
        workIssueUrl,
        expect.any(Error),
      );
      errorLog.mockRestore();
    });
  });

  describe('pending attachment operation contracts', () => {
    const createPendingAttachment = async (
      outbox: ConsoleAttachmentOutbox,
      url: string,
    ): Promise<{
      markdown: string;
      upload: jest.MockedFunction<
        NonNullable<
          ConsoleOperationContext['issueAttachmentRepository']
        >['uploadAttachment']
      >;
      resolveUpload: (result: IssueAttachmentUploadResult[]) => void;
    }> => {
      let resolveUpload!: (result: IssueAttachmentUploadResult[]) => void;
      const upload: jest.MockedFunction<
        NonNullable<
          ConsoleOperationContext['issueAttachmentRepository']
        >['uploadAttachment']
      > = jest.fn(
        (_request) =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      );
      const stored = await outbox.storeUpload(
        {
          issueOrPullRequestUrl: url,
          fileName: 'image.png',
          content: new Uint8Array([1, 2, 3]),
        },
        upload,
      );
      return { markdown: stored.markdown, upload, resolveUpload };
    };

    const processPendingWrites = async (
      outbox: ConsoleAttachmentOutbox,
      upload: NonNullable<
        ConsoleOperationContext['issueAttachmentRepository']
      >['uploadAttachment'],
    ): Promise<void> => {
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: async (requestPath, body) => {
          if (requestPath === '/api/comment')
            return handleComment(
              { ...context, attachmentOutbox: outbox },
              body,
            );
          if (requestPath === '/api/triage')
            return handleTriage({ ...context, attachmentOutbox: outbox }, body);
          return handleReview({ ...context, attachmentOutbox: outbox }, body);
        },
      });
    };

    it('replaces one pending image line in a new comment without reposting it', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-pending-comment-'),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const url = 'https://github.com/o/r/issues/1';
      const upload = await createPendingAttachment(outbox, url);
      const initialBody = `before\n${upload.markdown}\nafter`;
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        org: 'o',
        repo: 'r',
        number: 1,
        url,
        labels: [],
      });
      issueRepository.createCommentByUrl.mockResolvedValue({
        id: 301,
        author: 'HiromiShikata',
        body: initialBody,
        createdAt: new Date(0),
      });
      issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
        {
          id: 301,
          author: 'HiromiShikata',
          body: initialBody,
          createdAt: new Date(0),
        },
      ]);
      try {
        const response = await handleComment(
          { ...context, attachmentOutbox: outbox },
          { pjcode: 'acme', url, body: initialBody },
        );
        expect(response.statusCode).toBe(200);
        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);

        upload.resolveUpload([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image](https://github.com/user-attachments/image)',
          },
        ]);
        await processPendingWrites(outbox, upload.upload);

        expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 301 },
          'before\n![image](https://github.com/user-attachments/image)\nafter',
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('replaces a pending image line after a queued comment is posted', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-pending-queued-comment-'),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const url = 'https://github.com/o/r/issues/1';
      const upload = await createPendingAttachment(outbox, url);
      const initialBody = `before\n${upload.markdown}\nafter`;
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        org: 'o',
        repo: 'r',
        number: 1,
        url,
        labels: [],
      });
      issueRepository.createCommentByUrl.mockResolvedValue(
        Object.assign(mock<IssueComment>(), {
          ok: true,
          queued: true,
          queueEntryId: 'q1',
        }),
      );
      try {
        const response = await handleComment(
          { ...context, attachmentOutbox: outbox },
          { pjcode: 'acme', url, body: initialBody },
        );
        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual({ ok: true, queued: true });

        issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          {
            id: 303,
            author: 'HiromiShikata',
            body: initialBody,
            createdAt: new Date(0),
          },
        ]);
        upload.resolveUpload([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image](https://github.com/user-attachments/queued)',
          },
        ]);
        await processPendingWrites(outbox, upload.upload);

        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 303 },
          'before\n![image](https://github.com/user-attachments/queued)\nafter',
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it.each(['close', 'close_not_planned'] as const)(
      'posts the %s triage comment and closes before replacing its image line',
      async (action) => {
        const directory = fs.mkdtempSync(
          path.join(os.tmpdir(), `console-pending-triage-${action}-`),
        );
        const outbox = new ConsoleAttachmentOutbox({
          directory,
          inlineUploadWaitMs: 0,
        });
        const url = 'https://github.com/o/r/issues/1';
        const upload = await createPendingAttachment(outbox, url);
        const body = `close ${action}\n${upload.markdown}`;
        issueRepository.getIssueByUrl.mockResolvedValue({
          ...issue,
          org: 'o',
          repo: 'r',
          number: 1,
          url,
          labels: [],
        });
        issueRepository.createCommentByUrl.mockResolvedValue({
          id: 302,
          author: 'HiromiShikata',
          body,
          createdAt: new Date(0),
        });
        issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          {
            id: 302,
            author: 'HiromiShikata',
            body,
            createdAt: new Date(0),
          },
        ]);
        try {
          const response = await handleTriage(
            { ...context, attachmentOutbox: outbox },
            {
              pjcode: 'acme',
              action,
              issueUrl: url,
              projectItemId: 'PVTI_close_contract',
              commentBody: body,
            },
          );
          expect(response.statusCode).toBe(200);
          expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
          if (action === 'close_not_planned')
            expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
              url,
              'not_planned',
            );
          else
            expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
              url,
              'completed',
            );
          upload.resolveUpload([
            {
              fileName: 'image.png',
              status: 'uploaded',
              markdown: '![image](https://github.com/user-attachments/triage)',
            },
          ]);
          await processPendingWrites(outbox, upload.upload);
          expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
          expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
            { org: 'o', repo: 'r', commentId: 302 },
            `close ${action}\n![image](https://github.com/user-attachments/triage)`,
          );
        } finally {
          fs.rmSync(directory, { recursive: true, force: true });
        }
      },
    );

    it('replaces a pending review comment after a restart and preserves the posted object', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-pending-review-restart-'),
      );
      const first = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const url = 'https://github.com/o/r/pull/1';
      const upload = await createPendingAttachment(first, url);
      const body = `review\n${upload.markdown}`;
      issueRepository.requestChangesWithInlineComment.mockResolvedValue([
        { kind: 'reviewSummary', id: 401 },
        { kind: 'review', id: 402 },
      ]);
      issueRepository.getPullRequestReviewBody.mockResolvedValue(body);
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        org: 'o',
        repo: 'r',
        number: 1,
        url,
        labels: [],
      });
      issueRepository.listPullRequestReviewComments.mockResolvedValue([
        {
          id: 402,
          path: 'src/index.ts',
          line: 9,
          side: 'RIGHT',
          body,
          createdAt: new Date(0),
        },
      ]);
      issueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url,
          branchName: null,
          createdAt: new Date(0),
          isDraft: false,
          isConflicted: false,
          mergeable: 'MERGEABLE',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isBranchOutOfDate: false,
          isResolvedAllReviewComments: true,
          missingRequiredCheckNames: [],
          reviewDecision: null,
          ciStatusAvailability: 'AVAILABLE',
        },
      ]);
      try {
        const response = await handleReview(
          { ...context, attachmentOutbox: first },
          {
            pjcode: 'acme',
            action: 'request_changes',
            prUrl: url,
            projectItemId: 'PVTI_b',
            commentBody: body,
            changedFilePath: 'src/index.ts',
            line: 9,
            side: 'RIGHT',
          },
        );
        expect(response.statusCode).toBe(200);
        upload.resolveUpload([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image](https://github.com/user-attachments/review)',
          },
        ]);
        const restarted = new ConsoleAttachmentOutbox({ directory });
        await processPendingWrites(restarted, upload.upload);
        expect(
          issueRepository.requestChangesWithInlineComment,
        ).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          expect.objectContaining({ commentId: 402 }),
          'review\n![image](https://github.com/user-attachments/review)',
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('posts a pending review image to /api/issuecommentbody and replaces only its line after restart', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-pending-review-body-restart-'),
      );
      const first = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const url = 'https://github.com/o/r/pull/1';
      const upload = await createPendingAttachment(first, url);
      const body = `before\n${upload.markdown}\nafter`;
      const issueForComment = {
        ...issue,
        org: 'o',
        repo: 'r',
        number: 1,
        url,
      };
      issueRepository.getIssueByUrl.mockResolvedValue(issueForComment);
      issueRepository.listPullRequestReviewComments.mockResolvedValue([
        {
          id: 403,
          path: 'src/index.ts',
          line: 9,
          side: 'RIGHT',
          body: `${body}\nuser edit`,
          createdAt: new Date(0),
        },
      ]);
      try {
        await handleIssueCommentBodyUpdate(
          { ...context, attachmentOutbox: first },
          {
            issueUrl: url,
            commentId: 403,
            commentKind: 'review',
            body,
          },
        );
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 403 },
          body,
        );
        upload.resolveUpload([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown:
              '![image](https://github.com/user-attachments/review-body)',
          },
        ]);
        const restarted = new ConsoleAttachmentOutbox({ directory });
        await processPendingWrites(restarted, upload.upload);
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledTimes(2);
        expect(issueRepository.updateIssueCommentBody).toHaveBeenLastCalledWith(
          { org: 'o', repo: 'r', commentId: 403 },
          'before\n![image](https://github.com/user-attachments/review-body)\nafter\nuser edit',
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('posts a pending request_changes image without an inline path and replaces it after restart', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-pending-review-no-path-restart-'),
      );
      const first = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const url = 'https://github.com/o/r/pull/1';
      const upload = await createPendingAttachment(first, url);
      const body = `before\n${upload.markdown}\nafter`;
      issueRepository.requestChangesWithInlineComment.mockResolvedValue([
        { kind: 'issue', id: 404 },
      ]);
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [projectItemFor('PVTI_b', url, true)],
        project,
        cacheUsed: false,
      });
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        org: 'o',
        repo: 'r',
        number: 1,
        url,
      });
      issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
        {
          id: 404,
          author: 'user',
          body: `${body}\nuser edit`,
          createdAt: new Date(0),
        },
      ]);
      try {
        const response = await handleReview(
          { ...context, attachmentOutbox: first },
          {
            pjcode: 'acme',
            action: 'request_changes',
            prUrl: url,
            projectItemId: 'PVTI_b',
            commentBody: body,
          },
        );
        expect(response.statusCode).toBe(200);
        expect(
          issueRepository.requestChangesWithInlineComment,
        ).toHaveBeenCalledWith(url, null, body, null);
        upload.resolveUpload([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image](https://github.com/user-attachments/no-path)',
          },
        ]);
        const restarted = new ConsoleAttachmentOutbox({ directory });
        await processPendingWrites(restarted, upload.upload);
        expect(
          issueRepository.requestChangesWithInlineComment,
        ).toHaveBeenCalledTimes(1);
        expect(issueRepository.updateIssueCommentBody).toHaveBeenLastCalledWith(
          { org: 'o', repo: 'r', commentId: 404 },
          'before\n![image](https://github.com/user-attachments/no-path)\nafter\nuser edit',
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('ignores a pending approve_and_merge commentBody like an omitted commentBody', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-pending-approve-restart-'),
      );
      const first = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const url = 'https://github.com/o/r/pull/1';
      issueRepository.getAllIssues.mockResolvedValueOnce({
        issues: [projectItemFor('PVTI_pending_approve', url, true)],
        project,
        cacheUsed: false,
      });
      try {
        const request = {
          pjcode: 'acme',
          action: 'approve_and_merge' as const,
          prUrl: url,
          projectItemId: 'PVTI_pending_approve',
        };
        const withoutCommentBody = await handleReview(
          { ...context, attachmentOutbox: first },
          request,
        );
        const callsWithoutCommentBody = Object.fromEntries(
          Object.entries(issueRepository)
            .filter((entry): entry is [string, jest.Mock] =>
              jest.isMockFunction(entry[1]),
            )
            .map(([name, value]) => [name, value.mock.calls]),
        );
        jest.clearAllMocks();
        issueRepository.getAllIssues.mockResolvedValue({
          issues: [projectItemFor('PVTI_pending_approve', url, true)],
          project,
          cacheUsed: false,
        });
        const pending = await createPendingAttachment(first, url);
        const withCommentBody = await handleReview(
          { ...context, attachmentOutbox: first },
          { ...request, commentBody: pending.markdown },
        );
        const callsWithCommentBody = Object.fromEntries(
          Object.entries(issueRepository)
            .filter((entry): entry is [string, jest.Mock] =>
              jest.isMockFunction(entry[1]),
            )
            .map(([name, value]) => [name, value.mock.calls]),
        );
        expect(withCommentBody).toEqual(withoutCommentBody);
        expect(callsWithCommentBody).toEqual(callsWithoutCommentBody);
        expect(
          await fs.promises
            .readdir(path.join(directory, 'writes'))
            .catch(() => []),
        ).toEqual([]);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });

    it('replaces a pending review image with its permanent failure text', async () => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-pending-review-failure-'),
      );
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const url = 'https://github.com/o/r/pull/1';
      const upload = await createPendingAttachment(outbox, url);
      const body = `before\n${upload.markdown}\nafter`;
      issueRepository.requestChangesWithInlineComment.mockResolvedValue([
        { kind: 'reviewSummary', id: 501 },
        { kind: 'review', id: 502 },
      ]);
      issueRepository.getPullRequestReviewBody.mockResolvedValue(body);
      issueRepository.getIssueByUrl.mockResolvedValue({
        ...issue,
        org: 'o',
        repo: 'r',
        number: 1,
        url,
        labels: [],
      });
      issueRepository.listPullRequestReviewComments.mockResolvedValue([
        {
          id: 502,
          path: 'src/index.ts',
          line: 9,
          side: 'RIGHT',
          body,
          createdAt: new Date(0),
        },
      ]);
      issueRepository.findRelatedOpenPRs.mockResolvedValue([
        {
          url,
          branchName: null,
          createdAt: new Date(0),
          isDraft: false,
          isConflicted: false,
          mergeable: 'MERGEABLE',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isBranchOutOfDate: false,
          isResolvedAllReviewComments: true,
          missingRequiredCheckNames: [],
          reviewDecision: null,
          ciStatusAvailability: 'AVAILABLE',
        },
      ]);
      try {
        const response = await handleReview(
          { ...context, attachmentOutbox: outbox },
          {
            pjcode: 'acme',
            action: 'request_changes',
            prUrl: url,
            projectItemId: 'PVTI_b',
            commentBody: body,
            changedFilePath: 'src/index.ts',
            line: 9,
            side: 'RIGHT',
          },
        );
        expect(response.statusCode).toBe(200);

        upload.resolveUpload([
          {
            fileName: 'image.png',
            status: 'failed',
            error: 'invalid image',
            permanent: true,
          },
        ]);
        await processPendingWrites(outbox, upload.upload);

        expect(
          issueRepository.updatePullRequestReviewBody,
        ).toHaveBeenCalledWith(
          url,
          501,
          'before\n(attachment upload failed: image.png)\nafter',
        );
        expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
          { org: 'o', repo: 'r', commentId: 502 },
          'before\n(attachment upload failed: image.png)\nafter',
        );
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    });
  });

  it('keeps held attachment writes when posting fails with an unknown outcome', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-unknown-post-outbox-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({ directory });
      const uploadAttachment = jest.fn(
        () => new Promise<IssueAttachmentUploadResult[]>(() => {}),
      );
      const stored = await outbox.storeUpload(
        {
          issueOrPullRequestUrl: issue.url,
          fileName: 'image.png',
          content: new Uint8Array([1]),
        },
        uploadAttachment,
      );
      await expect(
        postTextWithAttachmentUpdates(
          { ...context, attachmentOutbox: outbox },
          issue.url,
          `See ${stored.markdown}`,
          [{ kind: 'issue', id: 7 }],
          async () => {
            throw new Error('network disconnected after the request');
          },
        ),
      ).rejects.toThrow('network disconnected after the request');
      expect(fs.readdirSync(path.join(directory, 'writes'))).toHaveLength(1);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('discards held attachment writes when posting is definitely rejected', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-rejected-post-outbox-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({ directory });
      const uploadAttachment = jest.fn(
        () => new Promise<IssueAttachmentUploadResult[]>(() => {}),
      );
      const stored = await outbox.storeUpload(
        {
          issueOrPullRequestUrl: issue.url,
          fileName: 'image.png',
          content: new Uint8Array([1]),
        },
        uploadAttachment,
      );
      const rejected = Object.assign(new Error('bad request'), { status: 400 });
      await expect(
        postTextWithAttachmentUpdates(
          { ...context, attachmentOutbox: outbox },
          issue.url,
          `See ${stored.markdown}`,
          [{ kind: 'issue', id: 7 }],
          async () => {
            throw rejected;
          },
        ),
      ).rejects.toThrow('bad request');
      expect(fs.readdirSync(path.join(directory, 'writes'))).toHaveLength(0);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('re-reads a deferred comment body immediately before replacing its attachment notice', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-deferred-comment-reread-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const uploadAttachment = jest.fn(
        () => new Promise<IssueAttachmentUploadResult[]>(() => {}),
      );
      const stored = await outbox.storeUpload(
        {
          issueOrPullRequestUrl: issue.url,
          fileName: 'image.png',
          content: new Uint8Array([1]),
        },
        uploadAttachment,
      );
      const pendingBody = `Before ${stored.markdown}`;
      const latestBody = `Latest edit ${stored.markdown}`;
      issueRepository.getIssueByUrl.mockResolvedValue(issue);
      let commentReadCount = 0;
      issueRepository.getIssueOrPullRequestComments.mockImplementation(
        async () => {
          commentReadCount += 1;
          return [
            {
              id: 7,
              author: 'user',
              body: commentReadCount === 1 ? pendingBody : latestBody,
              createdAt: new Date(0),
            },
          ];
        },
      );
      await handleIssueCommentBodyUpdate(
        { ...context, attachmentOutbox: outbox },
        {
          issueUrl: issue.url,
          commentBodyUpdateFromOutbox: true,
          attachmentIds: await outbox.referencedIds(stored.markdown),
        },
      );
      expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledWith(
        { org: 'o', repo: 'r', commentId: 7 },
        expect.stringContaining('Latest edit'),
      );
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('re-reads a deferred issue body immediately before replacing its attachment notice', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-deferred-issue-body-reread-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const uploadedMarkdown =
        '![image](https://github.com/user-attachments/image)';
      const uploadAttachment = jest.fn().mockResolvedValue([
        {
          fileName: 'image.png',
          status: 'uploaded' as const,
          markdown: uploadedMarkdown,
        },
      ]);
      const stored = await outbox.storeUpload(
        {
          issueOrPullRequestUrl: issue.url,
          fileName: 'image.png',
          content: new Uint8Array([1]),
        },
        uploadAttachment,
      );
      const pendingBody = `Before ${stored.markdown}`;
      const latestBody = `Latest edit ${stored.markdown}`;
      let latestEditVisible = false;
      issueRepository.getIssueByUrl.mockImplementation(async () => {
        return {
          ...issue,
          body: latestEditVisible ? latestBody : pendingBody,
        };
      });
      const resolveTextAfterUploads =
        outbox.resolveTextAfterUploads.bind(outbox);
      jest
        .spyOn(outbox, 'resolveTextAfterUploads')
        .mockImplementation(async (text, waitMs) => {
          latestEditVisible = true;
          return resolveTextAfterUploads(text, waitMs);
        });
      await handleIssueBodyUpdate(
        { ...context, attachmentOutbox: outbox },
        {
          issueUrl: issue.url,
          issueBodyUpdateFromOutbox: true,
          attachmentIds: await outbox.referencedIds(stored.markdown),
          body: pendingBody,
        },
      );
      expect(issueRepository.updateIssueBody.mock.calls[0]?.[1]).toContain(
        'Latest edit',
      );
      expect(issueRepository.updateIssueBody.mock.calls[0]?.[1]).toContain(
        uploadedMarkdown,
      );
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('re-reads a deferred review body immediately before replacing its attachment notice', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-deferred-review-body-reread-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const uploadedMarkdown =
        '![image](https://github.com/user-attachments/image)';
      const uploadAttachment = jest.fn().mockResolvedValue([
        {
          fileName: 'image.png',
          status: 'uploaded' as const,
          markdown: uploadedMarkdown,
        },
      ]);
      const stored = await outbox.storeUpload(
        {
          issueOrPullRequestUrl: issue.url,
          fileName: 'image.png',
          content: new Uint8Array([1]),
        },
        uploadAttachment,
      );
      const prUrl = 'https://github.com/o/r/pull/1';
      const pendingBody = `Before ${stored.markdown}`;
      const latestBody = `Latest edit ${stored.markdown}`;
      issueRepository.findPullRequestReviewIdByBodyContaining.mockResolvedValue(
        7,
      );
      let latestEditVisible = false;
      issueRepository.getPullRequestReviewBody.mockImplementation(async () =>
        latestEditVisible ? latestBody : pendingBody,
      );
      const resolveTextAfterUploads =
        outbox.resolveTextAfterUploads.bind(outbox);
      jest
        .spyOn(outbox, 'resolveTextAfterUploads')
        .mockImplementation(async (text, waitMs) => {
          latestEditVisible = true;
          return resolveTextAfterUploads(text, waitMs);
        });
      await handleReview(
        { ...context, attachmentOutbox: outbox },
        {
          action: 'replace_review_body',
          prUrl,
          commentBodyUpdateFromOutbox: true,
          attachmentIds: await outbox.referencedIds(stored.markdown),
          commentBody: pendingBody,
        },
      );
      expect(issueRepository.updatePullRequestReviewBody).toHaveBeenCalledWith(
        prUrl,
        7,
        expect.stringContaining('Latest edit'),
      );
      expect(issueRepository.updatePullRequestReviewBody).toHaveBeenCalledWith(
        prUrl,
        7,
        expect.stringContaining(uploadedMarkdown),
      );
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
