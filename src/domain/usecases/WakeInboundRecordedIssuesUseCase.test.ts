import fs from 'fs';
import os from 'os';
import path from 'path';
import { WakeInboundRecordedIssuesUseCase } from './WakeInboundRecordedIssuesUseCase';
import { NodeFileInboundWakeStateRepository } from '../../adapter/repositories/NodeFileInboundWakeStateRepository';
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
      removePending: jest.fn(async () => undefined),
      writePending: jest.fn(),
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
      removePending: jest.fn(async () => undefined),
      writePending: jest.fn(),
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
    expect(wakeState.removePending).toHaveBeenCalledWith([
      { issueUrl, recordedAtIso: '2026-12-13T11:10:00.000Z' },
      { issueUrl, recordedAtIso: '2026-12-13T11:49:00.000Z' },
    ]);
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
      writePending: jest.fn(),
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
    expect(wakeState.writePending).toHaveBeenCalledWith([pending[0]]);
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
});
