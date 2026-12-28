import fs from 'fs';
import os from 'os';
import path from 'path';
import { WakeInboundRecordedIssuesUseCase } from './WakeInboundRecordedIssuesUseCase';
import { NodeFileInboundWakeStateRepository } from '../../adapter/repositories/NodeFileInboundWakeStateRepository';
import type {
  InboundMessageSource,
  InboundWakePending,
} from '../entities/inboundMessage/InboundTriageRecord';
describe('WakeInboundRecordedIssuesUseCase', () => {
  it('does not wake a destination-free pending entry', async () => {
    const updateStatus = jest.fn(async () => undefined);
    const pendingEntry = {
      issueUrl: 'placeholder',
      recordedAtIso: '2026-12-13T11:10:00.000Z',
    };
    Object.defineProperty(pendingEntry, 'issueUrl', { value: null });
    const wakeState = {
      readPending: jest.fn(async () => [pendingEntry]),
      updatePending: jest.fn(async () => undefined),
      writePending: jest.fn(async () => undefined),
    };
    const useCase = new WakeInboundRecordedIssuesUseCase({
      wakeStateRepository: wakeState,
      projectRepository: {
        findProjectIdByUrl: jest.fn(async () => 'P1'),
        getProject: jest.fn(async () => ({
          id: 'P1',
          status: {
            statuses: [{ id: 'awaiting', name: 'Awaiting Workspace' }],
          },
          nextActionHour: null,
          nextActionDate: null,
        })),
      },
      issueRepository: {
        getAllIssues: jest.fn(async () => ({ issues: [] })),
        updateStatus,
        clearProjectField: jest.fn(async () => undefined),
      },
      issueCommentRepository: { getCommentsFromIssue: jest.fn(async () => []) },
    });
    const result = await useCase.execute({
      projectUrl: 'https://github.com/orgs/example/projects/1',
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });
    expect(result).toEqual({ woken: [], skipped: [], failed: [] });
    expect(updateStatus).not.toHaveBeenCalled();
  });
  it('wakes a task once when several pending entries share its hour', async () => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/1';
    const wakeState = {
      readPending: jest.fn(async () => [
        { issueUrl, recordedAtIso: '2026-12-13T11:10:00.000Z' },
        { issueUrl, recordedAtIso: '2026-12-13T11:49:00.000Z' },
      ]),
      updatePending: jest.fn(async () => undefined),
      writePending: jest.fn(async () => undefined),
    };
    const issueRepository = {
      getAllIssues: jest.fn(async () => ({
        issues: [
          {
            url: issueUrl,
            status: 'Icebox',
            isClosed: false,
            isPr: false,
            nextActionHour: null,
            nextActionDate: null,
          },
        ],
      })),
      updateStatus: jest.fn(async () => undefined),
      clearProjectField: jest.fn(async () => undefined),
    };
    const useCase = new WakeInboundRecordedIssuesUseCase({
      wakeStateRepository: wakeState,
      projectRepository: {
        findProjectIdByUrl: jest.fn(async () => 'P1'),
        getProject: jest.fn(async () => ({
          id: 'P1',
          status: {
            statuses: [{ id: 'awaiting', name: 'Awaiting Workspace' }],
          },
          nextActionHour: null,
          nextActionDate: null,
        })),
      },
      issueRepository,
      issueCommentRepository: { getCommentsFromIssue: jest.fn(async () => []) },
    });

    const result = await useCase.execute({
      projectUrl: 'https://github.com/orgs/example/projects/1',
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });

    expect(result.woken).toEqual([
      {
        issueUrl,
        previousStatus: 'Icebox',
        reason: null,
        messageSource: null,
        recordedAtIso: '2026-12-13T11:10:00.000Z',
      },
    ]);
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(wakeState.updatePending).toHaveBeenCalledWith({
      remove: [
        { issueUrl, recordedAtIso: '2026-12-13T11:10:00.000Z' },
        { issueUrl, recordedAtIso: '2026-12-13T11:49:00.000Z' },
      ],
      replace: [],
    });
  });

  it('defers Preparation and removes other skipped due entries', async () => {
    const issue = {
      url: 'https://github.com/example-org/example-tasks/issues/1',
      status: 'Preparation',
      isClosed: false,
      isPr: false,
      nextActionHour: 3,
      nextActionDate: new Date('2026-12-13T00:00:00.000Z'),
    };
    const skippedIssues = [
      {
        url: 'https://github.com/example-org/example-tasks/issues/2',
        status: 'Todo by human',
        isClosed: false,
        isPr: false,
      },
      {
        url: 'https://github.com/example-org/example-tasks/issues/3',
        status: 'In Tmux by human',
        isClosed: false,
        isPr: false,
      },
      {
        url: 'https://github.com/example-org/example-tasks/issues/4',
        status: 'Done',
        isClosed: false,
        isPr: false,
      },
      {
        url: 'https://github.com/example-org/example-tasks/issues/5',
        status: 'Todo by human',
        isClosed: true,
        isPr: false,
      },
      {
        url: 'https://github.com/example-org/example-tasks/issues/6',
        status: 'Todo by human',
        isClosed: false,
        isPr: true,
      },
    ].map((skippedIssue) => ({
      ...skippedIssue,
      nextActionHour: null,
      nextActionDate: null,
    }));
    const wakeIssues = [
      {
        url: 'https://github.com/example-org/example-tasks/issues/7',
        status: 'Icebox',
        isClosed: false,
        isPr: false,
        nextActionHour: 4,
        nextActionDate: new Date('2026-12-13T00:00:00.000Z'),
      },
      {
        url: 'https://github.com/example-org/example-tasks/issues/8',
        status: 'Disabled',
        isClosed: false,
        isPr: false,
        nextActionHour: 5,
        nextActionDate: new Date('2026-12-13T00:00:00.000Z'),
      },
    ];
    const allIssues = [issue, ...skippedIssues, ...wakeIssues];
    const pending = allIssues.map((pendingIssue) => ({
      issueUrl: pendingIssue.url,
      recordedAtIso: '2026-12-13T15:00:00.000Z',
    }));
    const wakeState = {
      readPending: jest.fn(async () => pending),
      updatePending: jest.fn(async () => undefined),
      writePending: jest.fn(async () => undefined),
    };
    const project = {
      id: 'P1',
      status: {
        name: 'Status',
        fieldId: 'SF',
        statuses: [
          {
            id: 'A',
            name: 'Awaiting Workspace',
            color: 'BLUE',
            description: '',
          },
        ],
      },
      nextActionHour: { name: 'Hour', fieldId: 'HF', options: [] },
      nextActionDate: { name: 'Date', fieldId: 'DF' },
    };
    const projects = {
      findProjectIdByUrl: jest.fn(async () => 'P1'),
      getProject: jest.fn(async () => project),
    };
    const issues = {
      getAllIssues: jest.fn(async () => ({ issues: allIssues })),
      updateStatus: jest.fn(async () => undefined),
      clearProjectField: jest.fn(async () => undefined),
    };
    const result = await new WakeInboundRecordedIssuesUseCase({
      wakeStateRepository: wakeState,
      projectRepository: projects,
      issueRepository: issues,
      issueCommentRepository: { getCommentsFromIssue: jest.fn(async () => []) },
    }).execute({
      projectUrl: 'https://github.com/orgs/example/projects/1',
      nowIso: '2026-12-13T16:00:00.000Z',
      dryRun: false,
    });
    expect(result.woken).toEqual(
      wakeIssues.map((wakeIssue) => ({
        issueUrl: wakeIssue.url,
        previousStatus: wakeIssue.status,
        reason: null,
        messageSource: null,
        recordedAtIso: '2026-12-13T15:00:00.000Z',
      })),
    );
    expect(result.skipped).toEqual([
      { issueUrl: issue.url, reason: 'preparation' },
      { issueUrl: skippedIssues[0].url, reason: 'todoByHuman' },
      { issueUrl: skippedIssues[1].url, reason: 'inTmuxByHuman' },
      { issueUrl: skippedIssues[2].url, reason: 'done' },
      { issueUrl: skippedIssues[3].url, reason: 'closed' },
      { issueUrl: skippedIssues[4].url, reason: 'pullRequest' },
    ]);
    expect(issues.updateStatus).toHaveBeenCalledTimes(2);
    expect(issues.clearProjectField).toHaveBeenCalledTimes(4);
    expect(wakeState.updatePending).toHaveBeenCalledWith({
      remove: pending.slice(1),
      replace: [{ ...pending[0], heldInPreparation: true }],
    });
  });

  it('does not remove entries appended while waking issues', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-usecase-'));
    try {
      const repository = new NodeFileInboundWakeStateRepository(
        path.join(d, 'wake.json'),
      );
      const processed = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      };
      const appended = {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
        recordedAtIso: '2026-12-13T00:00:00.000Z',
      };
      await repository.appendPending([processed]);
      let appendDuringWake: Promise<void> | undefined;
      const issueRepository = {
        getAllIssues: jest.fn(async () => ({
          issues: [
            {
              url: processed.issueUrl,
              status: 'Icebox',
              isClosed: false,
              isPr: false,
              nextActionHour: null,
              nextActionDate: null,
            },
          ],
        })),
        updateStatus: jest.fn(async () => {
          appendDuringWake = repository.appendPending([appended]);
          await appendDuringWake;
        }),
        clearProjectField: jest.fn(async () => undefined),
      };
      const useCase = new WakeInboundRecordedIssuesUseCase({
        wakeStateRepository: repository,
        projectRepository: {
          findProjectIdByUrl: jest.fn(async () => 'P1'),
          getProject: jest.fn(async () => ({
            id: 'P1',
            status: {
              statuses: [{ id: 'awaiting', name: 'Awaiting Workspace' }],
            },
            nextActionHour: null,
            nextActionDate: null,
          })),
        },
        issueRepository,
        issueCommentRepository: {
          getCommentsFromIssue: jest.fn(async () => []),
        },
      });
      await useCase.execute({
        projectUrl: 'https://github.com/orgs/example/projects/1',
        nowIso: '2026-12-13T16:00:00.000Z',
        dryRun: false,
      });
      expect(await appendDuringWake).toBeUndefined();
      expect(await repository.readPending()).toEqual([appended]);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  const issueUrl = 'https://github.com/example-org/example-tasks/issues/1';
  const projectUrl = 'https://github.com/orgs/example/projects/1';
  const recordTime = '2026-12-13T11:10:00.000Z';
  const sentAtIso = '2026-12-13T10:00:00.000Z';
  const messageSource: InboundMessageSource = {
    channel: 'slack',
    messageId: 'm1',
    sentAtIso,
  };
  const recordComment = (createdAt: string, source = messageSource) => ({
    content: `Channel: ${source.channel}\nSent at (UTC): ${source.sentAtIso}`,
    createdAt: new Date(createdAt),
  });
  const agentReport = (
    createdAt: string,
    content = 'From: :robot: worker\n```json\n{}\n```',
  ) => ({
    content,
    createdAt: new Date(createdAt),
  });
  const makeWakeUseCase = (input: {
    issue?: {
      url: string;
      status: string;
      isClosed?: boolean;
      isPr?: boolean;
      nextActionHour?: number | null;
      nextActionDate?: Date | null;
    };
    pending: InboundWakePending[];
    comments?: unknown[];
    commentError?: Error;
  }) => {
    const wakeStateRepository = {
      readPending: jest.fn(async () => input.pending),
      updatePending: jest.fn(async () => undefined),
      writePending: jest.fn(async () => undefined),
    };
    const issueRepository = {
      getAllIssues: jest.fn(async () => ({
        issues: [
          {
            ...(input.issue ?? { url: issueUrl, status: 'Awaiting Owner' }),
            isClosed: input.issue?.isClosed ?? false,
            isPr: input.issue?.isPr ?? false,
            nextActionHour: input.issue?.nextActionHour ?? null,
            nextActionDate: input.issue?.nextActionDate ?? null,
          },
        ],
      })),
      updateStatus: jest.fn(async () => undefined),
      clearProjectField: jest.fn(async () => undefined),
    };
    const issueCommentRepository = {
      getCommentsFromIssue: jest.fn(async () => {
        if (input.commentError) throw input.commentError;
        return input.comments ?? [];
      }),
    };
    const useCase = new WakeInboundRecordedIssuesUseCase({
      wakeStateRepository,
      projectRepository: {
        findProjectIdByUrl: jest.fn(async () => 'P1'),
        getProject: jest.fn(async () => ({
          id: 'P1',
          status: {
            statuses: [{ id: 'awaiting', name: 'Awaiting Workspace' }],
          },
          nextActionHour: null,
          nextActionDate: null,
        })),
      },
      issueRepository,
      issueCommentRepository,
    });
    return {
      useCase,
      wakeStateRepository,
      issueRepository,
      issueCommentRepository,
    };
  };
  const inputPendingFor = (pendingIssueUrl: string): InboundWakePending[] => [
    { issueUrl: pendingIssueUrl, recordedAtIso: recordTime, messageSource },
  ];

  it.each<{
    name: string;
    pending: InboundWakePending[];
    comments: unknown[];
    expectedWake: boolean;
  }>([
    {
      name: 'drops a held reservation after a report later than its record',
      pending: [
        {
          issueUrl,
          recordedAtIso: recordTime,
          heldInPreparation: true,
          messageSource,
        },
      ],
      comments: [
        recordComment('2026-12-13T11:00:00.000Z'),
        agentReport(
          '2026-12-13T11:11:00.000Z',
          'From: :robot: worker\n```json\n{"status":"done"}\n```\n> example-company example-name 2026-12-13T10:00:00Z: reply sent',
        ),
      ],
      expectedWake: false,
    },
    {
      name: 'wakes an unheld reservation when a later report does not quote the send time',
      pending: [
        {
          issueUrl,
          recordedAtIso: recordTime,
          messageSource,
        },
      ],
      comments: [
        recordComment('2026-12-13T11:00:00.000Z'),
        agentReport('2026-12-13T11:11:00.000Z'),
      ],
      expectedWake: true,
    },
    {
      name: 'wakes when the report is before the record even after the run starts',
      pending: [
        {
          issueUrl,
          recordedAtIso: recordTime,
          heldInPreparation: true,
          messageSource,
        },
      ],
      comments: [
        agentReport('2026-12-13T11:05:00.000Z'),
        recordComment('2026-12-13T11:10:00.000Z'),
      ],
      expectedWake: true,
    },
    {
      name: 'wakes when the report is after the run starts but before the record',
      pending: [
        {
          issueUrl,
          recordedAtIso: recordTime,
          heldInPreparation: true,
          messageSource,
        },
      ],
      comments: [
        agentReport('2026-12-13T12:01:00.000Z'),
        recordComment('2026-12-13T12:02:00.000Z'),
      ],
      expectedWake: true,
    },
    {
      name: 'wakes a held reservation when a later report does not quote the record',
      pending: [
        {
          issueUrl,
          recordedAtIso: recordTime,
          heldInPreparation: true,
          messageSource,
        },
      ],
      comments: [
        recordComment('2026-12-13T11:00:00.000Z'),
        agentReport(
          '2026-12-13T11:11:00.000Z',
          'From: :robot: worker\n```json\n{"unrelated":true}\n```',
        ),
      ],
      expectedWake: true,
    },
  ])('$name', async ({ pending, comments, expectedWake }) => {
    const { useCase, wakeStateRepository, issueRepository } = makeWakeUseCase({
      pending,
      comments,
    });
    const result = await useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });
    expect(result.woken).toHaveLength(expectedWake ? 1 : 0);
    expect(result.skipped).toEqual(
      expectedWake ? [] : [{ issueUrl, reason: 'agentReportAfterRecord' }],
    );
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(
      expectedWake ? 1 : 0,
    );
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: pending,
      replace: [],
    });
  });

  it.each<{
    name: string;
    pending: InboundWakePending[];
    comments: unknown[];
  }>([
    {
      name: 'missing sentAtIso',
      pending: [
        {
          issueUrl,
          recordedAtIso: recordTime,
          heldInPreparation: true,
          messageSource: { channel: 'slack', messageId: 'm1' },
        },
      ],
      comments: [agentReport('2026-12-13T11:11:00.000Z')],
    },
    {
      name: 'missing matching record comment',
      pending: [
        {
          issueUrl,
          recordedAtIso: recordTime,
          heldInPreparation: true,
          messageSource,
        },
      ],
      comments: [
        recordComment('2026-12-13T11:00:00.000Z', {
          channel: 'slack',
          messageId: 'm1',
          sentAtIso: 'other',
        }),
        agentReport('2026-12-13T11:11:00.000Z'),
      ],
    },
  ])('wakes a held reservation with $name', async ({ pending, comments }) => {
    const { useCase, wakeStateRepository, issueRepository } = makeWakeUseCase({
      pending,
      comments,
    });
    const result = await useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });
    expect(result.woken).toHaveLength(1);
    expect(result.skipped).toEqual([]);
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: pending,
      replace: [],
    });
  });

  it('wakes and removes every reservation in a mixed held and unheld issue', async () => {
    const pending: InboundWakePending[] = [
      {
        issueUrl,
        recordedAtIso: recordTime,
        heldInPreparation: true,
        messageSource,
      },
      {
        issueUrl,
        recordedAtIso: '2026-12-13T11:20:00.000Z',
        messageSource: { ...messageSource, messageId: 'm2' },
      },
    ];
    const { useCase, wakeStateRepository, issueRepository } = makeWakeUseCase({
      pending,
      comments: [
        recordComment('2026-12-13T11:00:00.000Z'),
        agentReport('2026-12-13T11:11:00.000Z'),
      ],
    });
    const result = await useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });
    expect(result.woken).toHaveLength(1);
    expect(result.skipped).toEqual([]);
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: pending,
      replace: [],
    });
  });

  it('applies removals and flags in one locked update and calls the state repository once', async () => {
    const wokenIssueUrl =
      'https://github.com/example-org/example-tasks/issues/10';
    const preparationIssueUrl =
      'https://github.com/example-org/example-tasks/issues/11';
    const wokenEntry: InboundWakePending = {
      issueUrl: wokenIssueUrl,
      recordedAtIso: recordTime,
    };
    const preparationEntry: InboundWakePending = {
      issueUrl: preparationIssueUrl,
      recordedAtIso: recordTime,
    };
    const wakeStateRepository = {
      readPending: jest.fn(async () => [wokenEntry, preparationEntry]),
      updatePending: jest.fn(async () => undefined),
      writePending: jest.fn(async () => undefined),
    };
    const issueRepository = {
      getAllIssues: jest.fn(async () => ({
        issues: [
          {
            url: wokenIssueUrl,
            status: 'Icebox',
            isClosed: false,
            isPr: false,
            nextActionHour: null,
            nextActionDate: null,
          },
          {
            url: preparationIssueUrl,
            status: 'Preparation',
            isClosed: false,
            isPr: false,
            nextActionHour: null,
            nextActionDate: null,
          },
        ],
      })),
      updateStatus: jest.fn(async () => undefined),
      clearProjectField: jest.fn(async () => undefined),
    };
    const useCase = new WakeInboundRecordedIssuesUseCase({
      wakeStateRepository,
      projectRepository: {
        findProjectIdByUrl: jest.fn(async () => 'P1'),
        getProject: jest.fn(async () => ({
          id: 'P1',
          status: {
            statuses: [{ id: 'awaiting', name: 'Awaiting Workspace' }],
          },
          nextActionHour: null,
          nextActionDate: null,
        })),
      },
      issueRepository,
      issueCommentRepository: { getCommentsFromIssue: jest.fn(async () => []) },
    });

    await useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });

    expect(wakeStateRepository.updatePending).toHaveBeenCalledTimes(1);
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: [wokenEntry],
      replace: [{ ...preparationEntry, heldInPreparation: true }],
    });
  });

  it('wakes a plain reservation without a comment lookup, so a lookup failure does not affect it', async () => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/3';
    const plainEntry: InboundWakePending = {
      issueUrl,
      recordedAtIso: '2026-12-13T11:10:00.000Z',
    };
    const { useCase, wakeStateRepository, issueRepository } = makeWakeUseCase({
      issue: { url: issueUrl, status: 'Awaiting Owner' },
      pending: [plainEntry],
      commentError: new Error('comment lookup unavailable'),
    });
    const result = await useCase.execute({
      projectUrl: 'https://github.com/orgs/example/projects/1',
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });
    expect(result.failed).toEqual([]);
    expect(result.woken).toHaveLength(1);
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: [plainEntry],
      replace: [],
    });
  });

  it('does not read issue comments for a due reservation that was not held', async () => {
    const plainEntry: InboundWakePending = {
      issueUrl,
      recordedAtIso: recordTime,
    };
    const { useCase, issueCommentRepository, wakeStateRepository } =
      makeWakeUseCase({
        pending: [plainEntry],
      });

    const result = await useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });

    expect(result.woken).toHaveLength(1);
    expect(issueCommentRepository.getCommentsFromIssue).not.toHaveBeenCalled();
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: [plainEntry],
      replace: [],
    });
  });

  it('keeps a held reservation pending when its comment lookup fails', async () => {
    const heldEntry: InboundWakePending = {
      issueUrl,
      recordedAtIso: recordTime,
      heldInPreparation: true,
      messageSource,
    };
    const { useCase, wakeStateRepository, issueRepository } = makeWakeUseCase({
      pending: [heldEntry],
      commentError: new Error('comment lookup unavailable'),
    });

    const result = await useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });

    expect(result.woken).toEqual([]);
    expect(result.failed).toEqual([
      { issueUrl, reason: 'comment lookup unavailable' },
    ]);
    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(wakeStateRepository.updatePending).not.toHaveBeenCalled();
  });

  it('wakes the plain reservations of an issue whose held comment lookup fails', async () => {
    const heldEntry: InboundWakePending = {
      issueUrl,
      recordedAtIso: recordTime,
      heldInPreparation: true,
      messageSource,
    };
    const plainEntry: InboundWakePending = {
      issueUrl,
      recordedAtIso: '2026-12-13T11:20:00.000Z',
    };
    const { useCase, wakeStateRepository, issueRepository } = makeWakeUseCase({
      pending: [heldEntry, plainEntry],
      commentError: new Error('comment lookup unavailable'),
    });

    const result = await useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });

    expect(result.woken).toHaveLength(1);
    expect(result.failed).toEqual([
      { issueUrl, reason: 'comment lookup unavailable' },
    ]);
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: [plainEntry],
      replace: [],
    });
  });

  it('keeps a Preparation reservation without consulting issue comments', async () => {
    const issueUrl = 'https://github.com/example-org/example-tasks/issues/4';
    const { useCase, issueCommentRepository, wakeStateRepository } =
      makeWakeUseCase({
        issue: { url: issueUrl, status: 'Preparation' },
        pending: [{ issueUrl, recordedAtIso: '2026-12-13T11:10:00.000Z' }],
      });
    const result = await useCase.execute({
      projectUrl: 'https://github.com/orgs/example/projects/1',
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });
    expect(result.skipped).toEqual([{ issueUrl, reason: 'preparation' }]);
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: [],
      replace: [
        {
          issueUrl,
          recordedAtIso: '2026-12-13T11:10:00.000Z',
          heldInPreparation: true,
        },
      ],
    });
    expect(issueCommentRepository.getCommentsFromIssue).not.toHaveBeenCalled();
  });

  it('persists heldInPreparation for a due Preparation reservation and does not persist on dry run', async () => {
    const pending = inputPendingFor(issueUrl);
    const first = makeWakeUseCase({
      issue: { url: issueUrl, status: 'Preparation' },
      pending,
    });
    await first.useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });
    expect(first.wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: [],
      replace: [{ ...pending[0], heldInPreparation: true }],
    });
    const dryRun = makeWakeUseCase({
      issue: { url: issueUrl, status: 'Preparation' },
      pending,
    });
    await dryRun.useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: true,
    });
    expect(dryRun.wakeStateRepository.updatePending).not.toHaveBeenCalled();
  });

  it('flags only the due reservations of a Preparation task and keeps a not-yet-due sibling unflagged', async () => {
    const due = {
      issueUrl,
      recordedAtIso: '2026-12-13T11:10:00.000Z',
    };
    const notDue = {
      issueUrl,
      recordedAtIso: '2026-12-13T12:00:00.000Z',
    };
    const { useCase, wakeStateRepository } = makeWakeUseCase({
      issue: { url: issueUrl, status: 'Preparation' },
      pending: [due, notDue],
    });

    await useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });

    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: [],
      replace: [{ ...due, heldInPreparation: true }],
    });
  });

  it('drops a held reservation after it is retained through Preparation', async () => {
    const pending = inputPendingFor(issueUrl);
    const preparation = makeWakeUseCase({
      issue: { url: issueUrl, status: 'Preparation' },
      pending,
    });
    await preparation.useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T12:00:00.000Z',
      dryRun: false,
    });
    const retained: InboundWakePending = {
      ...pending[0],
      heldInPreparation: true,
    };
    const awaiting = makeWakeUseCase({
      pending: [retained],
      comments: [
        recordComment('2026-12-13T11:00:00.000Z'),
        agentReport(
          '2026-12-13T11:11:00.000Z',
          'From: :robot: worker\n```json\n{"status":"done"}\n```\n> example-company example-name 2026-12-13T10:00:00Z: reply sent',
        ),
      ],
    });
    const result = await awaiting.useCase.execute({
      projectUrl,
      nowIso: '2026-12-13T13:00:00.000Z',
      dryRun: false,
    });
    expect(result.woken).toEqual([]);
    expect(result.skipped).toEqual([
      { issueUrl, reason: 'agentReportAfterRecord' },
    ]);
    expect(awaiting.wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: [retained],
      replace: [],
    });
  });

  const gmailSource: InboundMessageSource = {
    channel: 'gmail',
    messageId: 'g1',
    sentAtIso: '2026-12-25T09:42:33.000Z',
  };
  const chatSource: InboundMessageSource = {
    channel: 'chat',
    messageId: 'spaces/AAA/messages/M1',
    sentAtIso: '2026-12-14T21:45:00.509647Z',
  };
  it.each<{
    name: string;
    messageSource: InboundMessageSource;
    reportCreatedAt: string;
    reportContent: string;
    expectedWake: boolean;
  }>([
    {
      name: 'drops a held reservation when a later report quotes the record instant',
      messageSource: gmailSource,
      reportCreatedAt: '2026-12-25T11:11:00.000Z',
      reportContent:
        'From: :robot: worker\n```json\n{"status":"done"}\n```\n> example-company example-name 2026-12-25T09:42:33Z: reply sent',
      expectedWake: false,
    },
    {
      name: 'wakes a held reservation when a later report does not quote the record instant',
      messageSource: gmailSource,
      reportCreatedAt: '2026-12-25T11:11:00.000Z',
      reportContent: 'From: :robot: worker\n```json\n{"status":"done"}\n```',
      expectedWake: true,
    },
    {
      name: 'wakes a held reservation when a report quotes the instant but predates the record',
      messageSource: gmailSource,
      reportCreatedAt: '2026-12-25T10:55:00.000Z',
      reportContent:
        'From: :robot: worker\n```json\n{"status":"done"}\n```\n> example-company example-name 2026-12-25T09:42:33Z: reply sent',
      expectedWake: true,
    },
    {
      name: 'drops a held Chat reservation when a later report quotes the verbatim record instant with microseconds',
      messageSource: chatSource,
      reportCreatedAt: '2026-12-25T11:11:00.000Z',
      reportContent:
        'From: :robot: worker\n```json\n{"status":"done"}\n```\n> example-company example-name 2026-12-14T21:45:00.509647Z: reply sent',
      expectedWake: false,
    },
    {
      name: 'drops a held Chat reservation when a later report quotes the record instant truncated to the second',
      messageSource: chatSource,
      reportCreatedAt: '2026-12-25T11:11:00.000Z',
      reportContent:
        'From: :robot: worker\n```json\n{"status":"done"}\n```\n> example-company example-name 2026-12-14T21:45:00Z: reply sent',
      expectedWake: false,
    },
  ])('$name', async (testCase) => {
    const { messageSource, reportCreatedAt, reportContent, expectedWake } =
      testCase;
    const pending: InboundWakePending[] = [
      {
        issueUrl,
        recordedAtIso: '2026-12-25T11:10:00.000Z',
        heldInPreparation: true,
        messageSource,
      },
    ];
    const { useCase, wakeStateRepository, issueRepository } = makeWakeUseCase({
      pending,
      comments: [
        {
          content: `Sender: sender@example.com\nSent at (UTC): ${messageSource.sentAtIso}\nChannel: ${messageSource.channel}\nConversation id: conversation-1`,
          createdAt: new Date('2026-12-25T11:00:00.000Z'),
        },
        agentReport(reportCreatedAt, reportContent),
      ],
    });
    const result = await useCase.execute({
      projectUrl,
      nowIso: '2026-12-25T12:00:00.000Z',
      dryRun: false,
    });
    expect(result.woken).toHaveLength(expectedWake ? 1 : 0);
    expect(result.skipped).toEqual(
      expectedWake ? [] : [{ issueUrl, reason: 'agentReportAfterRecord' }],
    );
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(
      expectedWake ? 1 : 0,
    );
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: pending,
      replace: [],
    });
  });

  const citingRecordedAtIso = '2026-12-28T02:39:17.000Z';
  const citingRecordCommentAt = '2026-12-28T02:39:17Z';
  const citingReportAt = '2026-12-28T02:44:13Z';
  const citingCheckNowIso = '2026-12-28T03:01:35.000Z';
  const reportQuoting = (quoted: string) =>
    'From: :robot: worker\n```json\n{"status":"done"}\n```\n> reply sent at ' +
    quoted;

  it.each<{
    name: string;
    sentAtIso: string;
    recordCommentSentAtIso: string;
    reportCreatedAt: string;
    reportContent: string;
    expectedWake: boolean;
  }>([
    {
      name: 'drops an unheld reservation when a later JSON report quotes the verbatim send time',
      sentAtIso: '2026-12-28T02:37:19Z',
      recordCommentSentAtIso: '2026-12-28T02:37:19Z',
      reportCreatedAt: citingReportAt,
      reportContent: reportQuoting('2026-12-28T02:37:19Z'),
      expectedWake: false,
    },
    {
      name: 'drops when the report quotes a millisecond send time verbatim',
      sentAtIso: '2026-12-28T02:37:19.000Z',
      recordCommentSentAtIso: '2026-12-28T02:37:19.000Z',
      reportCreatedAt: citingReportAt,
      reportContent: reportQuoting('2026-12-28T02:37:19.000Z'),
      expectedWake: false,
    },
    {
      name: 'drops when the report quotes a millisecond send time truncated to seconds',
      sentAtIso: '2026-12-28T02:37:19.509Z',
      recordCommentSentAtIso: '2026-12-28T02:37:19.509Z',
      reportCreatedAt: citingReportAt,
      reportContent: reportQuoting('2026-12-28T02:37:19Z'),
      expectedWake: false,
    },
    {
      name: 'wakes when the later report does not quote the send time',
      sentAtIso: '2026-12-28T02:37:19Z',
      recordCommentSentAtIso: '2026-12-28T02:37:19Z',
      reportCreatedAt: citingReportAt,
      reportContent: 'From: :robot: worker\n```json\n{"status":"done"}\n```',
      expectedWake: true,
    },
    {
      name: 'wakes when the report quotes a time one second after the send time',
      sentAtIso: '2026-12-28T02:37:19Z',
      recordCommentSentAtIso: '2026-12-28T02:37:19Z',
      reportCreatedAt: citingReportAt,
      reportContent: reportQuoting('2026-12-28T02:37:20Z'),
      expectedWake: true,
    },
    {
      name: 'wakes when the report quotes a time one second before the send time',
      sentAtIso: '2026-12-28T02:37:19Z',
      recordCommentSentAtIso: '2026-12-28T02:37:19Z',
      reportCreatedAt: citingReportAt,
      reportContent: reportQuoting('2026-12-28T02:37:18Z'),
      expectedWake: true,
    },
    {
      name: 'wakes when the report quotes a millisecond send time with a different millisecond part',
      sentAtIso: '2026-12-28T02:37:19.509Z',
      recordCommentSentAtIso: '2026-12-28T02:37:19.509Z',
      reportCreatedAt: citingReportAt,
      reportContent: reportQuoting('2026-12-28T02:37:19.100Z'),
      expectedWake: true,
    },
    {
      name: 'wakes when the citing report is posted before the record comment',
      sentAtIso: '2026-12-28T02:37:19Z',
      recordCommentSentAtIso: '2026-12-28T02:37:19Z',
      reportCreatedAt: '2026-12-28T02:38:00Z',
      reportContent: reportQuoting('2026-12-28T02:37:19Z'),
      expectedWake: true,
    },
    {
      name: 'wakes when the quoting report has no result JSON',
      sentAtIso: '2026-12-28T02:37:19Z',
      recordCommentSentAtIso: '2026-12-28T02:37:19Z',
      reportCreatedAt: citingReportAt,
      reportContent:
        'From: :robot: worker\n> reply sent at 2026-12-28T02:37:19Z',
      expectedWake: true,
    },
    {
      name: 'wakes when no record comment matches the reservation',
      sentAtIso: '2026-12-28T02:37:19Z',
      recordCommentSentAtIso: '2026-12-28T02:10:00Z',
      reportCreatedAt: citingReportAt,
      reportContent: reportQuoting('2026-12-28T02:37:19Z'),
      expectedWake: true,
    },
  ])('$name', async (testCase) => {
    const pending: InboundWakePending[] = [
      {
        issueUrl,
        recordedAtIso: citingRecordedAtIso,
        messageSource: {
          channel: 'slack',
          messageId: 'record-1',
          sentAtIso: testCase.sentAtIso,
        },
      },
    ];
    const { useCase, wakeStateRepository, issueRepository } = makeWakeUseCase({
      pending,
      comments: [
        recordComment(citingRecordCommentAt, {
          channel: 'slack',
          messageId: 'record-1',
          sentAtIso: testCase.recordCommentSentAtIso,
        }),
        agentReport(testCase.reportCreatedAt, testCase.reportContent),
      ],
    });
    const result = await useCase.execute({
      projectUrl,
      nowIso: citingCheckNowIso,
      dryRun: false,
    });
    expect(result.woken).toHaveLength(testCase.expectedWake ? 1 : 0);
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(
      testCase.expectedWake ? 1 : 0,
    );
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: pending,
      replace: [],
    });
  });

  it('keeps an unheld reservation pending without waking it when its comment lookup fails', async () => {
    const entry: InboundWakePending = {
      issueUrl,
      recordedAtIso: citingRecordedAtIso,
      messageSource: {
        channel: 'slack',
        messageId: 'record-1',
        sentAtIso: '2026-12-28T02:37:19Z',
      },
    };
    const { useCase, wakeStateRepository, issueRepository } = makeWakeUseCase({
      pending: [entry],
      commentError: new Error('comment lookup unavailable'),
    });
    const result = await useCase.execute({
      projectUrl,
      nowIso: citingCheckNowIso,
      dryRun: false,
    });
    expect(result.woken).toEqual([]);
    expect(result.failed).toEqual([
      { issueUrl, reason: 'comment lookup unavailable' },
    ]);
    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(wakeStateRepository.updatePending).not.toHaveBeenCalled();
  });

  it.each<{
    name: string;
    quotedSentAtIsos: string[];
    expectedWake: boolean;
  }>([
    {
      name: 'wakes both reservations of a task when only one of them is quoted',
      quotedSentAtIsos: ['2026-12-28T02:37:19Z'],
      expectedWake: true,
    },
    {
      name: 'drops both reservations of a task when every one of them is quoted',
      quotedSentAtIsos: ['2026-12-28T02:37:19Z', '2026-12-28T02:18:05Z'],
      expectedWake: false,
    },
  ])('$name', async ({ quotedSentAtIsos, expectedWake }) => {
    const pending: InboundWakePending[] = [
      {
        issueUrl,
        recordedAtIso: citingRecordedAtIso,
        messageSource: {
          channel: 'slack',
          messageId: 'record-1',
          sentAtIso: '2026-12-28T02:37:19Z',
        },
      },
      {
        issueUrl,
        recordedAtIso: '2026-12-28T02:20:00.000Z',
        messageSource: {
          channel: 'slack',
          messageId: 'record-2',
          sentAtIso: '2026-12-28T02:18:05Z',
        },
      },
    ];
    const { useCase, wakeStateRepository, issueRepository } = makeWakeUseCase({
      pending,
      comments: [
        recordComment('2026-12-28T02:20:00Z', {
          channel: 'slack',
          messageId: 'record-2',
          sentAtIso: '2026-12-28T02:18:05Z',
        }),
        recordComment(citingRecordCommentAt, {
          channel: 'slack',
          messageId: 'record-1',
          sentAtIso: '2026-12-28T02:37:19Z',
        }),
        agentReport(
          citingReportAt,
          'From: :robot: worker\n```json\n{"status":"done"}\n```\n' +
            quotedSentAtIsos.map((at) => '> reply sent at ' + at).join('\n'),
        ),
      ],
    });
    const result = await useCase.execute({
      projectUrl,
      nowIso: citingCheckNowIso,
      dryRun: false,
    });
    expect(result.woken).toHaveLength(expectedWake ? 1 : 0);
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(
      expectedWake ? 1 : 0,
    );
    expect(wakeStateRepository.updatePending).toHaveBeenCalledWith({
      remove: pending,
      replace: [],
    });
  });
});
