import type http from 'node:http';
import { describe, expect, it } from '@jest/globals';
import { createHttpServerGateway } from '../../../ui/src/adapter/repository/httpServerGateway';
import {
  PENDING_OPERATION_VALUE_KINDS,
  type PendingOperationKind,
  type PendingOperationValue,
} from '../../../ui/src/domain/PendingOperation';
import { createSseServerChangeStream } from '../../../ui/src/adapter/repository/sseServerChangeStream';
import type { ConsoleChangeLog } from '../../domain/consoleChangeLog';
import type { ConsoleOperation } from '../../domain/consoleOperation';
import type { ConsoleProject } from '../../domain/consoleProject';
import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import type { ConsoleStory } from '../../domain/consoleStory';
import { consoleChangeLogReadChangesAfter } from '../../usecase/consoleChangeLogReadChangesAfter';
import { consoleChangeLogReadFullSnapshot } from '../../usecase/consoleChangeLogReadFullSnapshot';
import type { ConsoleOperationApplyResult } from '../../usecase/consoleOperationApply';
import { createConsoleV2HttpHandler } from './consoleV2HttpHandler';
import { createConsoleV2NodeHttpServer } from './consoleV2NodeHttpServer';

const listen = async (server: http.Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server did not bind to a port');
  return address.port;
};

const createServerFixture = async (
  projectItems: ConsoleProjectItem[],
  changeLog?: ConsoleChangeLog,
  project: ConsoleProject = {
    pjcode: 'known',
    name: 'Known project',
    githubProjectUrl: 'https://github.com/example/known',
  },
  stories: ConsoleStory[] = [],
  operationApply?: (
    projectCode: string,
    operation: ConsoleOperation,
  ) => Promise<ConsoleOperationApplyResult>,
  issueOperationsEnabled = false,
) => {
  const logs = new Map<string, ConsoleChangeLog>();
  if (changeLog) logs.set(changeLog.projectCode, changeLog);
  const records = new Map<string, ConsoleProjectItem[]>();
  const sources = new Map<string, ConsoleProjectItem[]>();
  sources.set('known', projectItems);
  const changeLogRepository = {
    load: async (code: string) => logs.get(code),
    save: async (codeLog: ConsoleChangeLog) => {
      logs.set(codeLog.projectCode, codeLog);
    },
  };
  const projectItemRecordRepository = {
    load: async (code: string) => records.get(code),
    save: async (code: string, items: ConsoleProjectItem[]) => {
      records.set(code, items);
    },
  };
  const projectItemSource = {
    readCurrent: async (code: string) => {
      const items = sources.get(code);
      return items
        ? { kind: 'found' as const, project, stories, projectItems: items }
        : { kind: 'unknownProject' as const };
    },
  };
  const readChangesAfter = consoleChangeLogReadChangesAfter(
    {
      changeLogRepository,
      projectItemRecordRepository,
      projectItemSource,
    },
    1,
  );
  const readFullSnapshot = consoleChangeLogReadFullSnapshot(
    { changeLogRepository, projectItemRecordRepository, projectItemSource },
    1,
  );
  if (changeLog === undefined) await readFullSnapshot('known');
  else records.set('known', projectItems);
  const handler = createConsoleV2HttpHandler({
    accessToken: 'test-token',
    readChangesAfter,
    readFullSnapshot,
    streamPollIntervalMilliseconds: 1,
    waitMilliseconds: async () => undefined,
    logError: () => undefined,
    operationApply,
    issueOperationsEnabled,
  });
  const server = createConsoleV2NodeHttpServer({
    handle: handler,
    logError: () => undefined,
    accessToken: 'test-token',
  });
  const port = await listen(server);
  return {
    port,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
};

const authenticatedFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> =>
  fetch(input, {
    ...init,
    headers: { ...(init?.headers ?? {}), 'x-pv-token': 'test-token' },
  });

const createNetworkEventSource = (token: string) => (url: string | URL) => {
  const listeners = new Map<
    string,
    (event: { lastEventId?: string }) => void
  >();
  let closed = false;
  const source: {
    addEventListener: (
      type: string,
      listener: (event: { lastEventId?: string }) => void,
    ) => void;
    close: () => void;
    readyState: number;
    onerror: (() => void) | null;
  } = {
    addEventListener: (
      type: string,
      listener: (event: { lastEventId?: string }) => void,
    ) => listeners.set(type, listener),
    close: () => {
      closed = true;
    },
    readyState: 1,
    onerror: null,
  };
  void fetch(url, { headers: { 'x-pv-token': token } })
    .then(async (result) => {
      const body = await result.text();
      if (closed) return;
      const blocks = body.trim().split('\n\n');
      for (const block of blocks) {
        const eventName = block.match(/^event: (.+)$/m)?.[1] ?? 'message';
        const eventId = block.match(/^id: (.+)$/m)?.[1];
        listeners.get(eventName)?.({ lastEventId: eventId });
      }
    })
    .catch(() => source.onerror?.());
  return source;
};

describe('V2 server adapter integration', () => {
  it('accepts every client-queueable operation kind and preserves its value', async () => {
    const cases: ReadonlyArray<{
      kind: PendingOperationKind;
      projectItemId: string | null;
      value: PendingOperationValue;
    }> = [
      {
        kind: 'Status',
        projectItemId: 'item-1',
        value: { kind: 'Status', statusName: 'Todo', commentBody: null },
      },
      {
        kind: 'Story',
        projectItemId: 'item-1',
        value: { kind: 'Story', storyOptionId: null },
      },
      {
        kind: 'DeleteStory',
        projectItemId: null,
        value: { kind: 'DeleteStory', storyOptionId: 'story-1' },
      },
      {
        kind: 'Agent',
        projectItemId: 'item-1',
        value: { kind: 'Agent', agentOptionId: 'agent-1' },
      },
      {
        kind: 'NextActionDate',
        projectItemId: 'item-1',
        value: { kind: 'NextActionDate', nextActionDate: '2026-12-26' },
      },
      {
        kind: 'NextActionHour',
        projectItemId: 'item-1',
        value: { kind: 'NextActionHour', nextActionHour: 9 },
      },
      {
        kind: 'DependedIssue',
        projectItemId: 'item-1',
        value: {
          kind: 'DependedIssue',
          dependedIssueUrls: ['https://github.com/example/repo/issues/1'],
          replaceExisting: true,
        },
      },
      {
        kind: 'InTmuxByHuman',
        projectItemId: 'item-1',
        value: { kind: 'InTmuxByHuman' },
      },
      {
        kind: 'Close',
        projectItemId: 'item-1',
        value: { kind: 'Close', isClosed: true, closeReason: 'completed' },
      },
      {
        kind: 'Review',
        projectItemId: 'item-1',
        value: {
          kind: 'Review',
          reviewAction: 'requestChanges',
          commentBody: null,
        },
      },
      {
        kind: 'Triage',
        projectItemId: 'item-1',
        value: {
          kind: 'Triage',
          triageAction: 'snooze1Day',
          commentBody: null,
        },
      },
      {
        kind: 'Comment',
        projectItemId: 'item-1',
        value: { kind: 'Comment', commentBody: 'Comment' },
      },
      {
        kind: 'DeleteAllComments',
        projectItemId: 'item-1',
        value: { kind: 'DeleteAllComments' },
      },
      {
        kind: 'IssueRename',
        projectItemId: 'item-1',
        value: {
          kind: 'IssueRename',
          newTitle: 'New title',
          previousTitle: 'Previous title',
        },
      },
      {
        kind: 'IssueBodyUpdate',
        projectItemId: 'item-1',
        value: {
          kind: 'IssueBodyUpdate',
          body: 'New body',
          previousBody: 'Previous body',
        },
      },
      {
        kind: 'IssueCommentBodyUpdate',
        projectItemId: 'item-1',
        value: {
          kind: 'IssueCommentBodyUpdate',
          previousBody: 'Previous body',
          commentId: 'comment-1',
          body: 'Updated',
        },
      },
      {
        kind: 'ReviewComment',
        projectItemId: 'item-1',
        value: {
          kind: 'ReviewComment',
          path: 'src/file.ts',
          line: 1,
          side: 'RIGHT',
          body: 'Review',
        },
      },
      {
        kind: 'AttachmentUpload',
        projectItemId: 'item-1',
        value: {
          kind: 'AttachmentUpload',
          fileName: 'file.txt',
          contentBase64: 'ZmlsZQ==',
        },
      },
      {
        kind: 'StoryAdd',
        projectItemId: null,
        value: { kind: 'StoryAdd', storyName: 'New story', color: 'blue' },
      },
      {
        kind: 'StoryRename',
        projectItemId: null,
        value: {
          kind: 'StoryRename',
          storyOptionId: 'story-1',
          newName: 'Renamed',
        },
      },
      {
        kind: 'StoryColor',
        projectItemId: null,
        value: {
          kind: 'StoryColor',
          storyOptionId: 'story-1',
          newColor: 'red',
        },
      },
      {
        kind: 'StoryDescription',
        projectItemId: null,
        value: {
          kind: 'StoryDescription',
          storyOptionId: 'story-1',
          description: 'Description',
        },
      },
      {
        kind: 'StoryReorder',
        projectItemId: null,
        value: {
          kind: 'StoryReorder',
          storyOptionId: 'story-1',
          direction: 'down',
          targetStoryOptionId: null,
        },
      },
      {
        kind: 'StorySortByColor',
        projectItemId: null,
        value: { kind: 'StorySortByColor' },
      },
      {
        kind: 'CreateIssue',
        projectItemId: null,
        value: {
          kind: 'CreateIssue',
          nameWithOwner: 'example/repo',
          title: 'Issue',
          body: 'Body',
          storyName: null,
          agentOptionId: null,
          referenceUrl: null,
        },
      },
      {
        kind: 'CreateWorkflowIssue',
        projectItemId: null,
        value: {
          kind: 'CreateWorkflowIssue',
          nameWithOwner: 'example/repo',
          title: 'Workflow',
          body: 'Body',
        },
      },
      {
        kind: 'CreateTaskStatus',
        projectItemId: null,
        value: {
          kind: 'CreateTaskStatus',
          nameWithOwner: 'example/repo',
          title: 'Status',
        },
      },
      {
        kind: 'Timer',
        projectItemId: null,
        value: { kind: 'Timer', durationSeconds: 60 },
      },
      {
        kind: 'TimerSettings',
        projectItemId: null,
        value: {
          kind: 'TimerSettings',
          timerMode: true,
          projectMinutes: { known: 10 },
        },
      },
      {
        kind: 'ProjectMaximumPreparingIssues',
        projectItemId: null,
        value: {
          kind: 'ProjectMaximumPreparingIssues',
          maximumPreparingIssuesCount: 3,
        },
      },
      {
        kind: 'ClientDiagnosticsBatch',
        projectItemId: 'item-1',
        value: {
          kind: 'ClientDiagnosticsBatch',
          events: [
            {
              type: 'mount_snapshot',
              at: '2026-12-26T00:00:00.000Z',
              pageLoadId: 'page-1',
              bundleVersion: 'v1',
            },
          ],
        },
      },
    ];
    expect(new Set(cases.map(({ kind }) => kind))).toEqual(
      new Set(PENDING_OPERATION_VALUE_KINDS),
    );
    for (const testCase of cases) {
      let receivedOperation: ConsoleOperation | undefined;
      const fixture = await createServerFixture(
        [],
        undefined,
        undefined,
        [],
        async (_projectCode, operation) => {
          receivedOperation = operation;
          return { kind: 'applied' };
        },
        true,
      );
      try {
        const gateway = createHttpServerGateway({
          baseUrl: `http://127.0.0.1:${fixture.port}`,
          fetch: authenticatedFetch,
        });
        await expect(
          gateway.submitOperation('known', {
            operationId: `op-${testCase.kind}`,
            projectItemId: testCase.projectItemId,
            value: testCase.value,
          }),
        ).resolves.toEqual({ kind: 'applied' });
        expect(receivedOperation).toEqual({
          operationId: `op-${testCase.kind}`,
          kind: testCase.kind,
          projectItemId: testCase.projectItemId,
          value: testCase.value,
        });
      } finally {
        await fixture.close();
      }
    }
  });

  it('reads an unknown project and an empty known project through the real server', async () => {
    const fixture = await createServerFixture([]);
    try {
      const gateway = createHttpServerGateway({
        baseUrl: `http://127.0.0.1:${fixture.port}`,
        fetch: authenticatedFetch,
      });
      await expect(gateway.readChangesAfter('missing', 0)).resolves.toEqual({
        kind: 'unknownProject',
      });
      await expect(gateway.readChangesAfter('known', 0)).resolves.toEqual({
        kind: 'changes',
        latestRevision: 1,
        entries: [
          {
            revision: 1,
            change: {
              kind: 'upsertProject',
              project: {
                pjcode: 'known',
                name: 'Known project',
                githubProjectUrl: 'https://github.com/example/known',
              },
            },
          },
        ],
      });
      await expect(gateway.readFullSnapshot('known')).resolves.toEqual({
        kind: 'snapshot',
        latestRevision: 1,
        project: {
          pjcode: 'known',
          name: 'Known project',
          githubProjectUrl: 'https://github.com/example/known',
        },
        stories: [],
        projectItems: [],
      });
    } finally {
      await fixture.close();
    }
  });

  it('reports retained-range resync through HTTP and SSE', async () => {
    const item: ConsoleProjectItem = {
      projectItemId: 'item-1',
      kind: 'Issue',
      number: 1,
      title: 'Item',
      status: 'Todo',
      storyOptionId: null,
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: '2026-12-25T00:00:00.000Z',
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    };
    const changeLog: ConsoleChangeLog = {
      projectCode: 'known',
      retainedEntryLimit: 1,
      latestRevision: 2,
      entries: [{ revision: 2, change: { kind: 'upsert', projectItem: item } }],
    };
    const fixture = await createServerFixture([item], changeLog);
    try {
      const baseUrl = `http://127.0.0.1:${fixture.port}`;
      const gateway = createHttpServerGateway({
        baseUrl,
        fetch: authenticatedFetch,
      });
      await expect(gateway.readChangesAfter('known', 0)).resolves.toEqual({
        kind: 'fullResyncRequired',
        latestRevision: 3,
        reason: 'cursorOlderThanRetainedRange',
      });
      let resyncs = 0;
      let resolveResync: (() => void) | undefined;
      const resync = new Promise<void>((resolve) => {
        resolveResync = resolve;
      });
      const stream = createSseServerChangeStream({
        baseUrl,
        readCursorRevision: () => 0,
        createEventSource: createNetworkEventSource('test-token'),
      });
      const unsubscribe = stream.subscribe('known', {
        onPatch: () => undefined,
        onResync: () => {
          resyncs += 1;
          resolveResync?.();
        },
      });
      await resync;
      expect(resyncs).toBe(1);
      unsubscribe();
    } finally {
      await fixture.close();
    }
  });

  it('submits operations through the real server and returns its outcome', async () => {
    const cases: ReadonlyArray<{
      outcome: ConsoleOperationApplyResult;
      expected: { kind: 'applied' } | { kind: 'rejected'; reason: string };
    }> = [
      { outcome: { kind: 'applied' }, expected: { kind: 'applied' } },
      {
        outcome: { kind: 'rejected', reason: 'projectItemClosedElsewhere' },
        expected: {
          kind: 'rejected',
          reason: 'projectItemClosedElsewhere',
        },
      },
    ];

    for (const testCase of cases) {
      let receivedOperation: ConsoleOperation | undefined;
      const fixture = await createServerFixture(
        [],
        undefined,
        undefined,
        [],
        async (_projectCode, operation) => {
          receivedOperation = operation;
          return testCase.outcome;
        },
      );
      try {
        const gateway = createHttpServerGateway({
          baseUrl: `http://127.0.0.1:${fixture.port}`,
          fetch: authenticatedFetch,
        });
        await expect(
          gateway.submitOperation('known', {
            operationId: 'op-1',
            projectItemId: 'item-1',
            value: { kind: 'Close', isClosed: true },
          }),
        ).resolves.toEqual(testCase.expected);
        expect(receivedOperation).toEqual({
          operationId: 'op-1',
          projectItemId: 'item-1',
          kind: 'Close',
          value: { kind: 'Close', isClosed: true },
        });
      } finally {
        await fixture.close();
      }
    }
  });

  it('parses the current server snapshot project, story, and item values', async () => {
    const item: ConsoleProjectItem = {
      projectItemId: 'item-2',
      kind: 'PullRequest',
      number: 2,
      title: 'Current item',
      status: 'In progress',
      storyOptionId: 'story-1',
      agent: 'agent-login',
      nextActionDate: '2026-12-26',
      nextActionHour: 14,
      updatedAt: '2026-12-25T00:00:00.000Z',
      isClosed: false,
      assigneeLogins: ['assignee-login'],
      dependedIssueUrls: ['https://github.com/example/known/issues/1'],
      statusLabelTargetStatus: 'In progress',
      hasStatusLabelMismatch: true,
    };
    const project: ConsoleProject = {
      pjcode: 'known',
      name: 'Known project',
      githubProjectUrl: 'https://github.com/example/known',
      assigneeLogin: 'project-assignee',
      visibleAssigneeLogins: ['visible-assignee'],
      workflowBlockerStoryName: 'Blocked story',
      statusOptions: [{ name: 'In progress', color: 'yellow' }],
    };
    const story: ConsoleStory = {
      storyOptionId: 'story-1',
      name: 'Story',
      color: 'blue',
      description: 'Story description',
      order: 1,
    };
    const fixture = await createServerFixture([item], undefined, project, [
      story,
    ]);
    try {
      const gateway = createHttpServerGateway({
        baseUrl: `http://127.0.0.1:${fixture.port}`,
        fetch: authenticatedFetch,
      });
      await expect(gateway.readFullSnapshot('known')).resolves.toEqual({
        kind: 'snapshot',
        latestRevision: 5,
        project,
        stories: [story],
        projectItems: [
          {
            ...item,
            nextActionDate: new Date('2026-12-26T00:00:00.000Z'),
            updatedAt: new Date('2026-12-25T00:00:00.000Z'),
          },
        ],
      });
    } finally {
      await fixture.close();
    }
  });
});
