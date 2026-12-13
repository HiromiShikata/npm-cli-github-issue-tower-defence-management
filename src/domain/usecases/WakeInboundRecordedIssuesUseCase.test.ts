import { WakeInboundRecordedIssuesUseCase } from './WakeInboundRecordedIssuesUseCase';
describe('WakeInboundRecordedIssuesUseCase', () => {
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
    expect(result.woken).toEqual(wakeIssues.map((wakeIssue) => wakeIssue.url));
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
});
