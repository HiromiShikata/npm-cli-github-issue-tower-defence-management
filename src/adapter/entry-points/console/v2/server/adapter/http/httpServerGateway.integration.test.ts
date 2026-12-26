import type http from 'node:http';
import { describe, expect, it } from '@jest/globals';
import { createHttpServerGateway } from '../../../ui/src/adapter/repository/httpServerGateway';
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
  const readChangesAfter = consoleChangeLogReadChangesAfter({
    changeLogRepository,
  });
  const readFullSnapshot = consoleChangeLogReadFullSnapshot(
    { changeLogRepository, projectItemRecordRepository, projectItemSource },
    1,
  );
  if (changeLog === undefined) await readFullSnapshot('known');
  const handler = createConsoleV2HttpHandler({
    accessToken: 'test-token',
    readChangesAfter,
    readFullSnapshot,
    streamPollIntervalMilliseconds: 1,
    waitMilliseconds: async () => undefined,
    logError: () => undefined,
    operationApply,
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
        kind: 'upToDate',
        latestRevision: 0,
      });
      await expect(gateway.readFullSnapshot('known')).resolves.toEqual({
        kind: 'snapshot',
        latestRevision: 0,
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
        latestRevision: 2,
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
        latestRevision: 3,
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
