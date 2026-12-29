import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Issue } from '../../../domain/entities/Issue';
import {
  ComposeDashboardUseCase,
  dashboardComposeInputHasProjectData,
} from '../../../domain/usecases/dashboard/ComposeDashboardUseCase';
import { toDashboardDisplayLabel } from '../../../domain/usecases/dashboard/DashboardProjectCode';
import { writeDashboardRow } from '../handlers/dashboardRowWriter';
import { buildComposeDashboardInput } from './dashboardComposeService';

const ASSIGNEE = 'HiromiShikata';

const CONFIGURED_PROJECT_NAMES = [
  'acme',
  'globex',
  'initech',
  'umbrella',
  'soylent',
];

let issueCounter = 0;
const makeIssue = (overrides: Partial<Issue>): Issue => {
  issueCounter += 1;
  return {
    nameWithOwner: 'demo/repo',
    number: issueCounter,
    title: `Issue ${issueCounter}`,
    state: 'OPEN',
    status: null,
    story: null,
    nextActionDate: null,
    nextActionHour: null,
    estimationMinutes: null,
    dependedIssueUrls: [],
    completionDate50PercentConfidence: null,
    url: `https://github.com/demo/repo/issues/${issueCounter}`,
    assignees: [ASSIGNEE],
    labels: [],
    org: 'demo',
    repo: 'repo',
    body: '',
    itemId: `item-${issueCounter}`,
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: new Date('2026-06-13T08:18:45.000Z'),
    author: 'someone',
    closingIssueReferenceUrls: [],
    plainCrossRepoIssueReferenceUrls: [],
    agent: null,
    stateReason: null,
    ...overrides,
  };
};

describe('dashboard emitter filename matches composer lookup key', () => {
  let dir: string;

  beforeEach(() => {
    issueCounter = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-key-'));
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-29T13:17:00Z'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(CONFIGURED_PROJECT_NAMES)(
    'emits projects/%s.json under the full project name the composer reads',
    (projectName) => {
      writeDashboardRow({
        dashboardDataDir: dir,
        pjcode: projectName,
        assigneeLogin: ASSIGNEE,
        issues: [makeIssue({ status: 'Awaiting Workspace' })],
        generatedAt: '2026-06-26T12:00:00.000Z',
      });

      const composerLookupPath = path.join(
        dir,
        'projects',
        `${projectName}.json`,
      );
      expect(fs.existsSync(composerLookupPath)).toBe(true);
    },
  );

  it('detects compose files present when every project name file exists', () => {
    for (const projectName of CONFIGURED_PROJECT_NAMES) {
      writeDashboardRow({
        dashboardDataDir: dir,
        pjcode: projectName,
        assigneeLogin: ASSIGNEE,
        issues: [makeIssue({ status: 'Awaiting Workspace' })],
        generatedAt: '2026-06-26T12:00:00.000Z',
      });
    }
    fs.writeFileSync(
      path.join(dir, 'machine-status.json'),
      JSON.stringify({
        memPct: 1,
        cpuPct: 2,
        diskPct: 3,
        load: [0, 0, 0],
        cycleMinutes: 1,
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'token-status.json'),
      JSON.stringify({ tokens: [] }),
    );

    expect(
      dashboardComposeInputHasProjectData(
        buildComposeDashboardInput({
          dashboardDataDir: dir,
          projectNames: CONFIGURED_PROJECT_NAMES,
        }),
      ),
    ).toBe(true);
  });

  it('composes the full grid with no fallback row and shows the 2-char display labels', () => {
    const issuesByName: Record<string, Issue[]> = {
      acme: [
        makeIssue({ status: 'Failed Preparation' }),
        makeIssue({ status: 'Failed Preparation' }),
      ],
      globex: [makeIssue({ status: 'Awaiting Owner' })],
      initech: [makeIssue({ status: 'Awaiting Workspace' })],
      umbrella: [makeIssue({ status: 'Todo by human' })],
      soylent: [makeIssue({ status: 'Preparation' })],
    };
    for (const projectName of CONFIGURED_PROJECT_NAMES) {
      writeDashboardRow({
        dashboardDataDir: dir,
        pjcode: projectName,
        assigneeLogin: ASSIGNEE,
        issues: issuesByName[projectName],
        generatedAt: '2026-06-26T12:00:00.000Z',
      });
    }
    fs.writeFileSync(
      path.join(dir, 'machine-status.json'),
      JSON.stringify({
        memPct: 55,
        cpuPct: 62,
        diskPct: 93,
        load: [16, 23, 40],
        cycleMinutes: 13,
        hostname: '202603.example.com',
        capturedAtMs: Date.parse('2026-11-29T13:17:00Z'),
        runqueue: {
          epochSeconds: Date.parse('2026-11-29T13:17:00Z') / 1000 - 1,
          minPerCpu: 0,
          avgPerCpu: 1,
        },
        ioPressureSome60: 1,
        capturedAt: '2026-11-29T13:17:00Z',
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'token-status.json'),
      JSON.stringify({ tokens: [] }),
    );

    const composed = new ComposeDashboardUseCase().run(
      buildComposeDashboardInput({
        dashboardDataDir: dir,
        projectNames: CONFIGURED_PROJECT_NAMES,
      }),
    );

    const wrap = (line: string): string =>
      `<tt>${line.replace(/ /g, '&nbsp;')}</tt><br>`;
    const expected =
      [
        '<tt>13:17&nbsp;&nbsp;&nbsp;M&nbsp;&nbsp;D&nbsp;&nbsp;S&nbsp;&nbsp;LA&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;rn&nbsp;ra&nbsp;io&nbsp;wk&nbsp;&nbsp;tl</tt><br>',
        wrap('🔴2603 55 93  -  16  23  40 0  1  1  ?   ?'),
        wrap('      1  1  2   1  1  0  0  0  0  0  0'),
        wrap('  pj td ao fl  pp ws dp 🔴 🟡 1h 3h 5h'),
        wrap(
          `🟢${toDashboardDisplayLabel('acme')}  0  0  2   0  0  0  0  0  0  0  0`,
        ),
        wrap(
          `🟢${toDashboardDisplayLabel('globex')}  0  1  0   0  0  0  0  0  0  0  0`,
        ),
        wrap(
          `🟢${toDashboardDisplayLabel('initech')}  0  0  0   0  1  0  0  0  0  0  0`,
        ),
        wrap(
          `🟢${toDashboardDisplayLabel('umbrella')}  1  0  0   0  0  0  0  0  0  0  0`,
        ),
        wrap(
          `🟢${toDashboardDisplayLabel('soylent')}  0  0  0   1  0  0  0  0  0  0  0`,
        ),
        wrap(''),
      ].join('\n') + '\n';
    expect(composed).toBe(expected);
    expect(composed).not.toContain('--');
  });
});
