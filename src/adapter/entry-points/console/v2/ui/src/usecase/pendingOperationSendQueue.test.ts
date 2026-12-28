import { describe, expect, it } from 'vitest';
import { consoleOperationCreate } from '../../../server/domain/consoleOperation';
import { createHttpServerGateway } from '../adapter/repository/httpServerGateway';
import type { PendingOperationValue } from '../domain/PendingOperation';
import {
  overlayProjectPreparationLimit,
  type ProjectPreparationLimit,
} from '../domain/ProjectPreparationLimit';
import type { PendingOperationValueOperation } from './adapter-interface/localPendingOperationRepository';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { createInMemoryServerGateway } from './inMemoryServerGateway';
import { pendingOperationRejectedCountRead } from './pendingOperationRejectedCountRead';
import { pendingOperationSendQueue } from './pendingOperationSendQueue';

const canonicalOperationValues = [
  { kind: 'Status', statusName: 'status', commentBody: null },
  { kind: 'Story', storyOptionId: 'story-option' },
  { kind: 'DeleteStory', storyOptionId: 'story-option' },
  { kind: 'Agent', agentOptionId: 'agent-option' },
  { kind: 'NextActionDate', nextActionDate: '2026-12-24' },
  { kind: 'NextActionHour', nextActionHour: 9 },
  {
    kind: 'DependedIssue',
    dependedIssueUrls: ['https://example.com/issue'],
    replaceExisting: false,
  },
  { kind: 'InTmuxByHuman' },
  { kind: 'Close', isClosed: false },
  { kind: 'Review', reviewAction: 'approveAndMerge', commentBody: null },
  { kind: 'Triage', triageAction: 'unnecessary', commentBody: null },
  { kind: 'Comment', commentBody: 'comment' },
  { kind: 'DeleteAllComments' },
  { kind: 'IssueRename', newTitle: 'title' },
  { kind: 'IssueBodyUpdate', body: 'body' },
  { kind: 'IssueCommentBodyUpdate', commentId: 'comment-id', body: 'body' },
  {
    kind: 'ReviewComment',
    path: 'file.ts',
    line: 1,
    side: 'RIGHT',
    body: 'body',
  },
  { kind: 'AttachmentUpload', fileName: 'file.txt', contentBase64: 'ZmlsZQ==' },
  { kind: 'StoryAdd', storyName: 'story', color: '#ffffff' },
  { kind: 'StoryRename', storyOptionId: 'story-option', newName: 'new story' },
  { kind: 'StoryColor', storyOptionId: 'story-option', newColor: '#000000' },
  {
    kind: 'StoryDescription',
    storyOptionId: 'story-option',
    description: 'description',
  },
  {
    kind: 'StoryReorder',
    storyOptionId: 'story-option',
    direction: 'down',
    targetStoryOptionId: null,
  },
  { kind: 'StorySortByColor' },
  {
    kind: 'CreateIssue',
    nameWithOwner: 'owner/repository',
    title: 'title',
    body: 'body',
    storyName: null,
    agentOptionId: null,
    referenceUrl: null,
  },
  {
    kind: 'CreateWorkflowIssue',
    nameWithOwner: 'owner/repository',
    title: 'title',
    body: 'body',
  },
  {
    kind: 'CreateTaskStatus',
    nameWithOwner: 'owner/repository',
    title: 'title',
  },
  { kind: 'Timer', durationSeconds: 60 },
  { kind: 'TimerSettings', timerMode: true, projectMinutes: { project: 60 } },
  { kind: 'ProjectMaximumPreparingIssues', maximumPreparingIssuesCount: 3 },
] as const satisfies readonly PendingOperationValue[];

const operationWithValue = (
  operationId: string,
  value: PendingOperationValue,
): PendingOperationValueOperation => {
  const { kind, ...payload } = value;
  return {
    operationId,
    kind,
    projectItemId: `item-${operationId}`,
    value: payload,
    state: 'Queued',
    attemptCount: 0,
    rejectionReason: null,
    createdAt: new Date('2026-12-24T00:00:01Z'),
  } as PendingOperationValueOperation;
};

const operation = (
  operationId: string,
  state: 'Queued' | 'Sending' | 'Rejected' = 'Queued',
) => ({
  operationId,
  kind: 'Status' as const,
  projectItemId: 'item-1',
  value: { statusName: operationId, commentBody: null },
  state,
  attemptCount: 0,
  rejectionReason: state === 'Rejected' ? 'old reason' : null,
  createdAt: new Date(`2026-12-24T00:00:0${operationId === 'a' ? '1' : '2'}Z`),
});

type TimerSettingsDisplay = Omit<
  Extract<PendingOperationValue, { kind: 'TimerSettings' }>,
  'kind'
>;

type UnsupportedHeaderWriteCase =
  | {
      name: 'TimerSettings';
      value: Extract<PendingOperationValue, { kind: 'TimerSettings' }>;
      serverValue: TimerSettingsDisplay;
      displayedValue: TimerSettingsDisplay;
    }
  | {
      name: 'ProjectMaximumPreparingIssues';
      value: Extract<
        PendingOperationValue,
        { kind: 'ProjectMaximumPreparingIssues' }
      >;
      serverValue: ProjectPreparationLimit;
      displayedValue: ProjectPreparationLimit;
    };

const unsupportedHeaderWriteCases: readonly UnsupportedHeaderWriteCase[] = [
  {
    name: 'TimerSettings',
    value: {
      kind: 'TimerSettings',
      timerMode: false,
      projectMinutes: { acme: 10 },
    },
    serverValue: {
      timerMode: true,
      projectMinutes: { acme: 30 },
    },
    displayedValue: {
      timerMode: false,
      projectMinutes: { acme: 10 },
    },
  },
  {
    name: 'ProjectMaximumPreparingIssues',
    value: {
      kind: 'ProjectMaximumPreparingIssues',
      maximumPreparingIssuesCount: 7,
    },
    serverValue: {
      pjcode: 'p',
      repositoryNameWithOwner: 'example/acme',
      maximumPreparingIssuesCount: 5,
    },
    displayedValue: {
      pjcode: 'p',
      repositoryNameWithOwner: 'example/acme',
      maximumPreparingIssuesCount: 5,
    },
  },
];

describe('pendingOperationSendQueue', () => {
  it.each(unsupportedHeaderWriteCases)(
    'rejects a 501 unsupported-kind $name write, applies its display rule, counts the failure, and sends later operations',
    async ({ name, value, serverValue, displayedValue }) => {
      const localStore = createInMemoryLocalStore();
      await localStore.pendingOperationRepository.save(
        'p',
        operationWithValue('header-write', value),
      );
      await localStore.pendingOperationRepository.save('p', operation('later'));
      let submitCount = 0;
      const serverGateway = createHttpServerGateway({
        baseUrl: 'https://console.test',
        fetch: async () => {
          submitCount += 1;
          return submitCount === 1
            ? new Response(JSON.stringify({ kind: 'unsupportedKind' }), {
                status: 501,
                headers: { 'content-type': 'application/json' },
              })
            : new Response(JSON.stringify({ kind: 'applied' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
        },
      });

      await expect(
        pendingOperationSendQueue({ localStore, serverGateway })('p'),
      ).resolves.toEqual({
        kind: 'sent',
        appliedOperationIds: ['later'],
        rejectedOperationIds: ['header-write'],
        unreachedOperationId: null,
      });

      const rejectedOperation =
        await localStore.pendingOperationRepository.find('p', 'header-write');
      expect(rejectedOperation).toMatchObject({
        state: 'Rejected',
        rejectionReason: 'unsupportedKind',
      });
      await expect(
        pendingOperationRejectedCountRead({ localStore })('p'),
      ).resolves.toBe(1);
      expect(submitCount).toBe(2);

      if (name === 'ProjectMaximumPreparingIssues') {
        expect(
          overlayProjectPreparationLimit(
            serverValue,
            rejectedOperation === undefined ? [] : [rejectedOperation],
          ),
        ).toEqual(displayedValue);
      } else {
        expect(serverValue).not.toEqual(displayedValue);
        expect(displayedValue).toEqual({
          timerMode: value.timerMode,
          projectMinutes: value.projectMinutes,
        });
      }
    },
  );

  it('submits every value-carrying operation as a server-accepted value', async () => {
    const localStore = createInMemoryLocalStore();
    for (const [index, value] of canonicalOperationValues.entries()) {
      await localStore.pendingOperationRepository.save(
        'p',
        operationWithValue(`operation-${index}`, value),
      );
    }
    const queuedOperations =
      await localStore.pendingOperationRepository.listByProject('p');
    const gateway = createInMemoryServerGateway({
      submissions: canonicalOperationValues.map(() => ({ kind: 'applied' })),
    });

    await pendingOperationSendQueue({ localStore, serverGateway: gateway })(
      'p',
    );

    expect(gateway.calls.submitOperation).toHaveLength(
      canonicalOperationValues.length,
    );
    for (const [
      index,
      [, submitted],
    ] of gateway.calls.submitOperation.entries()) {
      const result = consoleOperationCreate(submitted);
      expect(result.kind).toBe('created');
      if (result.kind !== 'created') continue;
      expect(result.operation.kind).toBe(queuedOperations[index]?.kind);
    }
  });

  it('submits a project-targeted operation with a null project item id', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('project-a', {
      operationId: 'project-limit',
      kind: 'ProjectMaximumPreparingIssues',
      projectItemId: null,
      value: { maximumPreparingIssuesCount: 4 },
      state: 'Queued',
      attemptCount: 0,
      rejectionReason: null,
      createdAt: new Date('2026-12-24T00:00:00Z'),
    });
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'applied' }],
    });

    await expect(
      pendingOperationSendQueue({ localStore, serverGateway: gateway })(
        'project-a',
      ),
    ).resolves.toEqual({
      kind: 'sent',
      appliedOperationIds: ['project-limit'],
      rejectedOperationIds: [],
      unreachedOperationId: null,
    });
    expect(gateway.calls.submitOperation).toEqual([
      [
        'project-a',
        {
          operationId: 'project-limit',
          projectItemId: null,
          value: {
            kind: 'ProjectMaximumPreparingIssues',
            maximumPreparingIssuesCount: 4,
          },
        },
      ],
    ]);
  });

  it('resends interrupted Sending before queued operations and records gateway calls in order', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save(
      'p',
      operation('a', 'Sending'),
    );
    await localStore.pendingOperationRepository.save('p', operation('b'));
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'applied' }, { kind: 'rejected', reason: 'bad' }],
    });
    const result = await pendingOperationSendQueue({
      localStore,
      serverGateway: gateway,
    })('p');
    expect(result).toEqual({
      kind: 'sent',
      appliedOperationIds: ['a'],
      rejectedOperationIds: ['b'],
      unreachedOperationId: null,
    });
    expect(
      gateway.calls.submitOperation.map(([, sent]) => sent.operationId),
    ).toEqual(['a', 'b']);
    expect(
      await localStore.pendingOperationRepository.find('p', 'a'),
    ).toBeUndefined();
    expect(
      await localStore.pendingOperationRepository.find('p', 'b'),
    ).toMatchObject({ state: 'Rejected', rejectionReason: 'bad' });
  });

  it('saves rejected operations and sends every later queued operation', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('p', operation('a'));
    await localStore.pendingOperationRepository.save('p', operation('b'));
    const gateway = createInMemoryServerGateway({
      submissions: [
        { kind: 'rejected', reason: 'cannot apply' },
        { kind: 'applied' },
      ],
    });

    await expect(
      pendingOperationSendQueue({ localStore, serverGateway: gateway })('p'),
    ).resolves.toEqual({
      kind: 'sent',
      appliedOperationIds: ['b'],
      rejectedOperationIds: ['a'],
      unreachedOperationId: null,
    });
    expect(
      gateway.calls.submitOperation.map(([, sent]) => sent.operationId),
    ).toEqual(['a', 'b']);
    expect(
      await localStore.pendingOperationRepository.find('p', 'a'),
    ).toMatchObject({ state: 'Rejected', rejectionReason: 'cannot apply' });
    expect(
      await localStore.pendingOperationRepository.find('p', 'b'),
    ).toBeUndefined();
  });
  it('stops at notReached and leaves the current and later operations queued', async () => {
    const localStore = createInMemoryLocalStore();
    for (const id of ['a', 'b'])
      await localStore.pendingOperationRepository.save('p', operation(id));
    const gateway = createInMemoryServerGateway({
      submissions: [{ kind: 'notReached' }],
    });
    const result = await pendingOperationSendQueue({
      localStore,
      serverGateway: gateway,
    })('p');
    expect(result).toEqual({
      kind: 'sent',
      appliedOperationIds: [],
      rejectedOperationIds: [],
      unreachedOperationId: 'a',
    });
    expect(
      gateway.calls.submitOperation.map(([, sent]) => sent.operationId),
    ).toEqual(['a']);
    expect(
      (await localStore.pendingOperationRepository.find('p', 'a'))?.state,
    ).toBe('Queued');
    expect(
      (await localStore.pendingOperationRepository.find('p', 'b'))?.state,
    ).toBe('Queued');
  });
  it('returns a rejected operation to Queued and rethrows a gateway error', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('p', operation('a'));
    const gateway = createInMemoryServerGateway({
      submissions: [
        () => {
          throw new Error('offline');
        },
      ],
    });
    await expect(
      pendingOperationSendQueue({ localStore, serverGateway: gateway })('p'),
    ).rejects.toThrow('offline');
    expect(
      await localStore.pendingOperationRepository.find('p', 'a'),
    ).toMatchObject({ state: 'Queued' });
  });

  it('continues unrelated item groups and aggregates failures while preserving later same-group operations', async () => {
    const localStore = createInMemoryLocalStore();
    const saveOperation = async (
      operationId: string,
      projectItemId: string | null,
      createdAt: string,
    ) => {
      if (projectItemId === null)
        return localStore.pendingOperationRepository.save('p', {
          operationId,
          kind: 'ProjectMaximumPreparingIssues',
          projectItemId: null,
          value: { maximumPreparingIssuesCount: 1 },
          state: 'Queued',
          attemptCount: 0,
          rejectionReason: null,
          createdAt: new Date(createdAt),
        });
      return localStore.pendingOperationRepository.save('p', {
        ...operation(operationId),
        projectItemId,
        createdAt: new Date(createdAt),
      });
    };
    await saveOperation('a', 'item-1', '2026-12-24T00:00:01Z');
    await saveOperation('b', 'item-2', '2026-12-24T00:00:02Z');
    await saveOperation('c', 'item-1', '2026-12-24T00:00:03Z');
    await saveOperation('d', null, '2026-12-24T00:00:04Z');
    await saveOperation('e', null, '2026-12-24T00:00:05Z');
    await saveOperation('f', 'item-3', '2026-12-24T00:00:06Z');
    const firstError = new Error('item-1 unavailable');
    const secondError = new Error('project unavailable');
    const gateway = createInMemoryServerGateway({
      submissions: [
        () => {
          throw firstError;
        },
        { kind: 'applied' },
        () => {
          throw secondError;
        },
        { kind: 'applied' },
      ],
    });

    const result = pendingOperationSendQueue({
      localStore,
      serverGateway: gateway,
    })('p');
    await expect(result).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [firstError, secondError],
    });
    expect(
      gateway.calls.submitOperation.map(([, sent]) => sent.operationId),
    ).toEqual(['a', 'b', 'd', 'f']);
    for (const operationId of ['a', 'c', 'd', 'e'])
      expect(
        await localStore.pendingOperationRepository.find('p', operationId),
      ).toMatchObject({ state: 'Queued' });
    expect(
      await localStore.pendingOperationRepository.find('p', 'b'),
    ).toBeUndefined();
    expect(
      await localStore.pendingOperationRepository.find('p', 'f'),
    ).toBeUndefined();
  });
  it('skips Rejected operations without submitting them', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save(
      'p',
      operation('r', 'Rejected'),
    );
    const gateway = createInMemoryServerGateway();
    expect(
      await pendingOperationSendQueue({ localStore, serverGateway: gateway })(
        'p',
      ),
    ).toEqual({
      kind: 'sent',
      appliedOperationIds: [],
      rejectedOperationIds: [],
      unreachedOperationId: null,
    });
    expect(gateway.calls.submitOperation).toEqual([]);
    expect(
      await localStore.pendingOperationRepository.find('p', 'r'),
    ).toMatchObject({ state: 'Rejected', rejectionReason: 'old reason' });
  });
  it('throws an invariant error when Send is refused for an invalid operation state', async () => {
    const localStore = createInMemoryLocalStore();
    await localStore.pendingOperationRepository.save('p', {
      ...operation('a'),
      state: 'Invalid' as never,
    });
    const gateway = createInMemoryServerGateway({ submissions: [] });
    await expect(
      pendingOperationSendQueue({ localStore, serverGateway: gateway })('p'),
    ).rejects.toThrow();
    expect(gateway.calls.submitOperation).toEqual([]);
  });
});
