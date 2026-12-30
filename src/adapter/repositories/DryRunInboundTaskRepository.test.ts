import { DryRunInboundTaskRepository } from './DryRunInboundTaskRepository';
import type { InboundTaskRepository } from '../../domain/usecases/adapter-interfaces/InboundTaskRepository';
describe('DryRunInboundTaskRepository', () => {
  it('forwards counterparty rules to the observable counterparty search', async () => {
    const rules = {
      serviceDomains: ['service-a.example'],
      portalRelayDomains: ['portal-relay.example'],
      notificationPlatformDomains: [],
      dealNumberSubjectPatterns: [/^Deal No\. (\d+)$/],
      dealNumberTextPattern: null,
      dealCodePattern: null,
      platformRoomNoticeSubjectPattern: null,
      platformRoomIdTextPattern: null,
      platformRoomIdBodyPattern: null,
    };
    const reader: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      searchOpenTasksRecordingCounterpartyKeys: jest.fn(
        async (_repository, _keys, _ownDomains, forwardedRules) =>
          forwardedRules.serviceDomains.includes('service-a.example')
            ? [{ issueUrl: 'dry-run://counterparty', title: 'Deal No. 42' }]
            : [],
      ),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const repository = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });

    await expect(
      repository.searchOpenTasksRecordingCounterpartyKeys(
        {
          taskRepository: 'example-owner/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        [{ kind: 'platformDealNumber', value: '42' }],
        ['example.com'],
        rules,
      ),
    ).resolves.toEqual([
      { issueUrl: 'dry-run://counterparty', title: 'Deal No. 42' },
    ]);
  });

  it('delegates sender searches and returns the reader candidates', async () => {
    const candidates = [
      {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
        title: 'Waiting task',
      },
    ];
    const searchOpenTasksRecordingSender = jest.fn(async () => candidates);
    const reader: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      searchOpenTasksRecordingSender,
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const repository = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });

    await expect(
      repository.searchOpenTasksRecordingSender(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        'sender@example.com',
      ),
    ).resolves.toEqual(candidates);
    expect(searchOpenTasksRecordingSender).toHaveBeenCalledWith(
      {
        taskRepository: 'example-org/example-tasks',
        projectUrl: 'https://github.com/users/example-org/projects/7',
      },
      'sender@example.com',
    );
  });

  it('returns no sender candidates when the reader lacks the optional search', async () => {
    const reader: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const repository = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });

    await expect(
      repository.searchOpenTasksRecordingSender(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        'sender@example.com',
      ),
    ).resolves.toEqual([]);
  });

  it('delegates search but records writes without calling the reader', async () => {
    const reader = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const actions: string[] = [];
    const r = new DryRunInboundTaskRepository({
      reader,
      intendedActions: actions,
    });
    await r.searchOpenTasksMentioning(
      {
        taskRepository: 'example-org/example-tasks',
        projectUrl: 'https://github.com/users/example-org/projects/7',
      },
      'sender',
    );
    await r.searchOpenTasksRecordingConversation(
      {
        taskRepository: 'example-org/example-tasks',
        projectUrl: 'https://github.com/users/example-org/projects/7',
      },
      'conversation-1',
    );
    await expect(
      r.findTaskByExactTitleUpdatedSince({
        taskRepository: 'example-org/example-tasks',
        title: 'digest',
        updatedSinceIso: '2026-12-13T00:00:00Z',
      }),
    ).resolves.toBeNull();
    await r.commentOnTask(
      'https://github.com/example-org/example-tasks/issues/1',
      'body',
    );
    const createdWithSummary = await r.createTask({
      taskRepository: 'example-org/example-tasks',
      title: 'title',
      body: 'body',
      labelNames: ['inbound-message'],
    });
    const { summary, ...created } = createdWithSummary;
    expect(reader.searchOpenTasksMentioning).toHaveBeenCalled();
    expect(reader.searchOpenTasksRecordingConversation).toHaveBeenCalledWith(
      {
        taskRepository: 'example-org/example-tasks',
        projectUrl: 'https://github.com/users/example-org/projects/7',
      },
      'conversation-1',
    );
    expect(reader.commentOnTask).not.toHaveBeenCalled();
    expect(reader.createTask).not.toHaveBeenCalled();
    expect(actions).toEqual([
      'commentOnTask https://github.com/example-org/example-tasks/issues/1',
      'createTask example-org/example-tasks title',
    ]);
    expect(created).toEqual({ issueUrl: 'dry-run://new-task', title: 'title' });
    expect(summary).toBe('');
  });

  it('forwards sent-record searches with send times to the reader and returns none without one', async () => {
    const sentMessages = [
      { sentMessageId: '0123456789abcdef', sentAtIso: '2026-12-18T15:46:46Z' },
    ];
    const awaiting = {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
      title: 'awaiting reply',
    };
    const reader = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksMentioningSentMessages: jest.fn(async () => [awaiting]),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const withSearch = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });
    await expect(
      withSearch.searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        sentMessages,
      ),
    ).resolves.toEqual([awaiting]);
    expect(reader.searchOpenTasksMentioningSentMessages).toHaveBeenCalledWith(
      {
        taskRepository: 'example-org/example-tasks',
        projectUrl: 'https://github.com/users/example-org/projects/7',
      },
      sentMessages,
    );
    const withoutSearch = new DryRunInboundTaskRepository({
      reader: { ...reader, searchOpenTasksMentioningSentMessages: undefined },
      intendedActions: [],
    });
    await expect(
      withoutSearch.searchOpenTasksMentioningSentMessages(
        {
          taskRepository: 'example-org/example-tasks',
          projectUrl: 'https://github.com/users/example-org/projects/7',
        },
        sentMessages,
      ),
    ).resolves.toEqual([]);
  });

  it('delegates exact-title search to the reader', async () => {
    const task = {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/7',
      title: 'digest',
    };
    const reader = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => task),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const r = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });

    await expect(
      r.findTaskByExactTitleUpdatedSince({
        taskRepository: 'example-org/example-tasks',
        title: 'digest',
        updatedSinceIso: '2026-12-13T00:00:00Z',
      }),
    ).resolves.toBe(task);
    expect(reader.findTaskByExactTitleUpdatedSince).toHaveBeenCalledWith({
      taskRepository: 'example-org/example-tasks',
      title: 'digest',
      updatedSinceIso: '2026-12-13T00:00:00Z',
    });
  });

  it('delegates inbound-created task search to the reader', async () => {
    const candidates = [
      {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/8',
        title: 'Inbound task',
        body: 'Created from an inbound message by the inbound message ingest.',
      },
    ];
    const searchOpenTasksCreatedFromInboundSince = jest.fn(async () => ({
      tasks: candidates,
      commentLookupFailures: [],
    }));
    const reader = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      searchOpenTasksCreatedFromInboundSince,
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const repository = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });

    await expect(
      repository.searchOpenTasksCreatedFromInboundSince(
        'example-org/example-tasks',
        '2026-12-24T00:00:00Z',
      ),
    ).resolves.toEqual({ tasks: candidates, commentLookupFailures: [] });
    expect(searchOpenTasksCreatedFromInboundSince).toHaveBeenCalledWith(
      'example-org/example-tasks',
      '2026-12-24T00:00:00Z',
    );
  });

  it('returns no inbound-created tasks when the reader lacks the optional search', async () => {
    const reader: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const repository = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });

    await expect(
      repository.searchOpenTasksCreatedFromInboundSince(
        'example-org/example-tasks',
        '2026-12-24T00:00:00Z',
      ),
    ).resolves.toEqual({ tasks: [], commentLookupFailures: [] });
  });

  it('forwards search options to the reader', async () => {
    const reader = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const r: InboundTaskRepository = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });

    await r.searchOpenTasksMentioning(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'PROJ-374',
      {
        includeTitle: true,
      },
    );

    expect(reader.searchOpenTasksMentioning).toHaveBeenCalledWith(
      {
        taskRepository: 'o/r',
        projectUrl: 'https://github.com/users/o/projects/7',
      },
      'PROJ-374',
      { includeTitle: true },
    );
  });
});

describe('DryRunInboundTaskRepository conversation record check', () => {
  it('delegates the conversation record check to the reader', async () => {
    const taskRecordsConversation = jest.fn(async () => true);
    const reader: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      taskRecordsConversation,
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const r = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });
    const candidate = {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
      title: 'Task 1',
    };
    await expect(
      r.taskRecordsConversation(candidate, 'conversation-1'),
    ).resolves.toBe(true);
    expect(taskRecordsConversation).toHaveBeenCalledWith(
      candidate,
      'conversation-1',
    );
  });
});

describe('DryRunInboundTaskRepository duplicate checks', () => {
  const message = {
    messageId: 'message-1',
    channel: 'gmail' as const,
    conversationId: 'thread-1',
    senderAddress: 'sender@example.com',
    senderDisplayName: null,
    sentAtIso: '2026-12-13T01:00:00.000Z',
    subject: 'Subject',
    body: 'Body',
    labelIds: [],
    isSentByMailbox: false,
  };
  const issueUrl = 'https://github.com/example-org/example-tasks/issues/1';

  it.each([true, false])(
    'delegates the created-task lookup and returns %s',
    async (readerResult) => {
      const issueCreatedFromInboundMessage = jest.fn(async () => readerResult);
      const reader: InboundTaskRepository = {
        searchOpenTasksMentioning: jest.fn(async () => []),
        searchOpenTasksRecordingConversation: jest.fn(async () => []),
        findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
        commentOnTask: jest.fn(),
        createTask: jest.fn(),
        issueCreatedFromInboundMessage,
      };
      const repository = new DryRunInboundTaskRepository({
        reader,
        intendedActions: [],
      });

      await expect(
        repository.issueCreatedFromInboundMessage?.(issueUrl, message),
      ).resolves.toBe(readerResult);
      expect(issueCreatedFromInboundMessage).toHaveBeenCalledWith(
        issueUrl,
        message,
      );
    },
  );

  it.each([
    {
      name: 'forwards the record check to the reader',
      readerResult: true,
      expected: true,
    },
    {
      name: 'reports no record when the reader has no record check',
      readerResult: undefined,
      expected: false,
    },
  ])('$name', async ({ readerResult, expected }) => {
    const inboundMessageRecordedOn = jest.fn(async () => readerResult ?? false);
    const reader: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
      ...(readerResult === undefined ? {} : { inboundMessageRecordedOn }),
    };
    const repository = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });

    await expect(
      repository.inboundMessageRecordedOn?.(issueUrl, message),
    ).resolves.toBe(expected);
  });

  it.each([
    {
      name: 'forwards the created-task lookup to the reader',
      readerResult: {
        issueUrl,
        title: 'Created task',
      },
      expected: {
        issueUrl,
        title: 'Created task',
      },
    },
    {
      name: 'reports no created task when the reader has no lookup',
      readerResult: undefined,
      expected: null,
    },
  ])('$name', async ({ readerResult, expected }) => {
    const findTaskCreatedFromInboundMessage = jest.fn(
      async () => readerResult ?? null,
    );
    const reader: InboundTaskRepository = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
      ...(readerResult === undefined
        ? {}
        : { findTaskCreatedFromInboundMessage }),
    };
    const repository = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });

    await expect(
      repository.findTaskCreatedFromInboundMessage?.({
        taskRepository: 'example-org/example-tasks',
        message,
      }),
    ).resolves.toEqual(expected);
  });
});
