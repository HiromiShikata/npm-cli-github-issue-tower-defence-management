import { WakeInboundRecordedIssuesUseCase } from './WakeInboundRecordedIssuesUseCase';
describe('WakeInboundRecordedIssuesUseCase', () => {
  it('deduplicates due URLs, wakes eligible issues, removes skips, and retains failures', async () => {
    const issue = {
      url: 'https://github.com/example-org/example-tasks/issues/1',
      status: 'Preparation',
      isClosed: false,
      isPr: false,
      nextActionHour: 3,
      nextActionDate: new Date('2026-12-13T00:00:00.000Z'),
    };
    const pending = [
      { issueUrl: issue.url, recordedAtIso: '2026-12-13T15:00:00.000Z' },
      { issueUrl: issue.url, recordedAtIso: '2026-12-13T15:30:00.000Z' },
      {
        issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
        recordedAtIso: '2026-12-13T15:00:00.000Z',
      },
    ];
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
      getAllIssues: jest.fn(async () => ({ issues: [issue] })),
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
    expect(result.woken).toEqual([issue.url]);
    expect(result.skipped[0].reason).toBe('notFound');
    expect(issues.updateStatus).toHaveBeenCalledWith(project, issue, 'A');
    expect(issues.clearProjectField).toHaveBeenCalledTimes(2);
    expect(wakeState.writePending).toHaveBeenCalledWith([]);
  });
});
