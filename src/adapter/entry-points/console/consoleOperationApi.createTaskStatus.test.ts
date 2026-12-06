import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { writeConsoleActionRecord } from './consoleActionResultStore';
import {
  type ConsoleOperationContext,
  handleCreateIssue,
  handleCreateTaskStatus,
  handleCreateWorkflowIssue,
} from './consoleOperationApi';

const ACTION_ID = 'create-status-action-1';
const ISSUE_URL = 'https://github.com/acme-labs/portal/issues/42';
const MARKER = `<!-- tdpm-create-action-id: ${ACTION_ID} -->`;
const RETENTION_MS = 24 * 60 * 60 * 1000;
const MARGIN_MS = 600_000;

describe('handleCreateTaskStatus', () => {
  let issueRepository: ReturnType<typeof mock<IssueRepository>>;
  let context: ConsoleOperationContext;

  const statusBody = (overrides: Record<string, unknown> = {}) => ({
    actionId: ACTION_ID,
    nameWithOwner: 'acme-labs/portal',
    title: 'New task title',
    ...overrides,
  });

  beforeEach(() => {
    jest.useFakeTimers();
    issueRepository = mock<IssueRepository>();
    issueRepository.getAuthenticatedUserLogin.mockResolvedValue('alice');
    context = {
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => null,
      isPjcodeConfigured: () => true,
      isRepositoryConfigured: () => true,
      consoleDataOutputDir: null,
      issueAttachmentRepository: null,
      resolveProjectRepository: null,
      invalidateProject: null,
      updateProjectCacheEntry: null,
      patchItemIntoQueuedTab: null,
      resolveWorkflowProjectBinding: null,
      workflowRepositoryNameWithOwner: null,
    };
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const run = async (body: Record<string, unknown>) => {
    const pending = handleCreateTaskStatus(context, body);
    await jest.runAllTimersAsync();
    return pending;
  };

  it('answers with the marked issue the server already created for the action id', async () => {
    const requestedAtMs = Date.parse('2026-03-01T09:00:00.000Z');
    jest.setSystemTime(requestedAtMs);
    issueRepository.listIssuesCreatedSince.mockResolvedValue([
      {
        url: ISSUE_URL,
        title: 'New task title',
        number: '42',
        body: `Task body\n\n${MARKER}`,
        state: 'open',
      },
    ]);

    const response = await run(statusBody());

    expect(response).toEqual({
      statusCode: 200,
      body: { ok: true, url: ISSUE_URL },
    });
    expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledWith({
      owner: 'acme-labs',
      repositoryName: 'portal',
      creator: 'alice',
      title: 'New task title',
      actionId: ACTION_ID,
      createdNotBeforeMs: requestedAtMs - RETENTION_MS - MARGIN_MS,
    });
  });

  it('ignores issues whose body does not carry the action id marker', async () => {
    issueRepository.listIssuesCreatedSince.mockResolvedValue([
      {
        url: ISSUE_URL,
        title: 'New task title',
        number: '42',
        body: 'Task body with no marker',
        state: 'open',
      },
    ]);

    const response = await run(statusBody());

    expect(response).toEqual({
      statusCode: 200,
      body: { ok: false, error: 'No task was created for this action.' },
    });
  });

  it('answers not created only after the whole listing window finds nothing', async () => {
    issueRepository.listIssuesCreatedSince.mockResolvedValue([]);

    const response = await run(statusBody());

    expect({
      response,
      listingCalls: issueRepository.listIssuesCreatedSince.mock.calls.length,
    }).toEqual({
      response: {
        statusCode: 200,
        body: { ok: false, error: 'No task was created for this action.' },
      },
      listingCalls: 6,
    });
  });

  it('answers 503 and does not claim the task was absent when GitHub cannot be reached', async () => {
    issueRepository.listIssuesCreatedSince.mockRejectedValue(
      new Error('network unreachable'),
    );
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});

    const response = await run(statusBody());

    errorLog.mockRestore();
    expect(response).toEqual({
      statusCode: 503,
      body: {
        ok: false,
        error: 'GitHub could not be reached to confirm the task creation.',
      },
    });
  });

  it.each([
    ['actionId', { actionId: undefined }, 'actionId is required'],
    ['title', { title: undefined }, 'title is required'],
    [
      'nameWithOwner',
      { nameWithOwner: undefined },
      'nameWithOwner is required',
    ],
    [
      'owner/repo format',
      { nameWithOwner: 'no-slash' },
      'nameWithOwner must be in owner/repo format',
    ],
  ])(
    'rejects a request without a valid %s with 400 before any lookup',
    async (_label, override, message) => {
      const response = await run(statusBody(override));

      expect({
        statusCode: response.statusCode,
        body: response.body,
        listingCalls: issueRepository.listIssuesCreatedSince.mock.calls.length,
      }).toEqual({
        statusCode: 400,
        body: { error: message },
        listingCalls: 0,
      });
    },
  );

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
    'rejects invalid nameWithOwner %s in every creation handler',
    async (nameWithOwner) => {
      const taskStatusResponse = await run(statusBody({ nameWithOwner }));
      expect(taskStatusResponse.statusCode).toBe(400);

      const createIssueResponse = await handleCreateIssue(context, {
        actionId: ACTION_ID,
        nameWithOwner,
        title: 'New issue title',
        storyName: '',
        pjcode: 'acme',
      });
      expect(createIssueResponse.statusCode).toBe(400);

      const createWorkflowIssueResponse = await handleCreateWorkflowIssue(
        issueRepository,
        { nameWithOwner, title: 'New workflow issue' },
        () => true,
      );
      expect(createWorkflowIssueResponse.statusCode).toBe(400);
    },
  );

  it('accepts the specified nameWithOwner format', async () => {
    const response = await run(
      statusBody({ nameWithOwner: 'Owner/repo.name-1_x' }),
    );

    expect(response.statusCode).toBe(200);
  });

  describe('creation-time bound from the stored creation intent', () => {
    const recordedAtMs = 1_700_000_000_000;
    let consoleDataOutputDir: string;

    beforeEach(() => {
      jest.setSystemTime(recordedAtMs + 5_000);
      consoleDataOutputDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'create-task-status-'),
      );
      context = { ...context, consoleDataOutputDir };
      issueRepository.listIssuesCreatedSince.mockResolvedValue([]);
    });

    afterEach(() => {
      fs.rmSync(consoleDataOutputDir, { recursive: true, force: true });
    });

    it('passes createdNotBeforeMs of the stored record time minus ten minutes when the action store holds a record for the action id', async () => {
      writeConsoleActionRecord(
        consoleDataOutputDir,
        ACTION_ID,
        {
          recordedAtMs,
          statusCode: 200,
          body: { ok: false, issueCreated: false },
        },
        recordedAtMs,
      );

      await run(statusBody());

      expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledWith(
        expect.objectContaining({
          actionId: ACTION_ID,
          createdNotBeforeMs: recordedAtMs - MARGIN_MS,
        }),
      );
    });

    it('passes createdNotBeforeMs of the request time minus the action result retention and ten minutes when the action store holds no record for the action id', async () => {
      const requestedAtMs = Date.now();

      await run(statusBody());

      const bounds = issueRepository.listIssuesCreatedSince.mock.calls.map(
        ([query]) => query.createdNotBeforeMs,
      );
      expect(bounds.length).toBeGreaterThan(0);
      expect(bounds).toEqual(
        bounds.map(() => requestedAtMs - RETENTION_MS - MARGIN_MS),
      );
    });

    it('passes createdNotBeforeMs of the earlier of the stored record time or the retention window minus ten minutes and the time a valid queued age reaches back to minus one hour', async () => {
      const minuteMs = 60 * 1000;
      const hourMs = 60 * minuteMs;
      const dayMs = 24 * hourMs;
      const clockStepToleranceMs = hourMs;
      const requestedAtMs = recordedAtMs + 5_000;
      const rows: Array<{
        label: string;
        recordedAgoMs: number | null;
        enqueuedAgeMs: unknown;
        expectedBoundMs: number;
      }> = [
        {
          label: 'no record and queued three days before the request',
          recordedAgoMs: null,
          enqueuedAgeMs: 3 * dayMs,
          expectedBoundMs: requestedAtMs - 3 * dayMs - clockStepToleranceMs,
        },
        {
          label: 'no record and queued one hour before the request',
          recordedAgoMs: null,
          enqueuedAgeMs: hourMs,
          expectedBoundMs: requestedAtMs - RETENTION_MS - MARGIN_MS,
        },
        {
          label: 'a record from two hours before the request and no queued age',
          recordedAgoMs: 2 * hourMs,
          enqueuedAgeMs: undefined,
          expectedBoundMs: requestedAtMs - 2 * hourMs - MARGIN_MS,
        },
        {
          label:
            'a record from two hours before the request and a queued age reaching before the record',
          recordedAgoMs: 2 * hourMs,
          enqueuedAgeMs: 2 * dayMs,
          expectedBoundMs: requestedAtMs - 2 * dayMs - clockStepToleranceMs,
        },
        {
          label:
            'a record from five minutes before the request and a queued age of six minutes',
          recordedAgoMs: 5 * minuteMs,
          enqueuedAgeMs: 6 * minuteMs,
          expectedBoundMs: requestedAtMs - 6 * minuteMs - clockStepToleranceMs,
        },
        {
          label: 'no record and a negative queued age',
          recordedAgoMs: null,
          enqueuedAgeMs: -hourMs,
          expectedBoundMs: requestedAtMs - RETENTION_MS - MARGIN_MS,
        },
        {
          label: 'no record and a queued age sent as a string',
          recordedAgoMs: null,
          enqueuedAgeMs: String(3 * dayMs),
          expectedBoundMs: requestedAtMs - RETENTION_MS - MARGIN_MS,
        },
        {
          label: 'no record and an infinite queued age',
          recordedAgoMs: null,
          enqueuedAgeMs: Number.POSITIVE_INFINITY,
          expectedBoundMs: requestedAtMs - RETENTION_MS - MARGIN_MS,
        },
      ];
      const results: Array<{
        label: string;
        listed: boolean;
        bounds: Array<number | undefined>;
      }> = [];

      for (const [index, row] of rows.entries()) {
        const actionId = `queued-status-${index}`;
        jest.setSystemTime(requestedAtMs);
        issueRepository.listIssuesCreatedSince.mockClear();
        if (row.recordedAgoMs !== null) {
          const rowRecordedAtMs = requestedAtMs - row.recordedAgoMs;
          writeConsoleActionRecord(
            consoleDataOutputDir,
            actionId,
            {
              recordedAtMs: rowRecordedAtMs,
              statusCode: 200,
              body: { ok: false, issueCreated: false },
            },
            rowRecordedAtMs,
          );
        }
        const overrides: Record<string, unknown> = { actionId };
        if (row.enqueuedAgeMs !== undefined) {
          overrides.enqueuedAgeMs = row.enqueuedAgeMs;
        }

        await run(statusBody(overrides));

        const bounds = issueRepository.listIssuesCreatedSince.mock.calls.map(
          ([query]) => query.createdNotBeforeMs,
        );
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
  });
});
