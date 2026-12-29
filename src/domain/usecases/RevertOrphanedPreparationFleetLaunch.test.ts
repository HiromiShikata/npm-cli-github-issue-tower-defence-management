import {
  FleetLaunchDependencies,
  RevertOrphanedPreparationUseCase,
} from './RevertOrphanedPreparationUseCase';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import {
  WorkerLaunchRecord,
  WorkerLaunchSettlement,
} from '../entities/WorkerLaunchRecord';
import {
  WorkerHost,
  WorkerHostAwLaunch,
  WorkerHostLivenessReading,
} from './adapter-interfaces/WorkerLaunchLivenessRepository';

const PROJECT_URL = 'https://github.com/orgs/user/projects/1';
const ISSUE_URL = 'https://github.com/user/repo/issues/10';
const NOW_ISO = '2027-01-15T08:00:00Z';
const NOW = Date.parse(NOW_ISO) / 1000;
const STALE_THRESHOLD_MINUTES = 30;
const AWAITING_WORKSPACE_ID = '1';
const PREPARATION_ID = '2';
const FAILED_PREPARATION_ID = '5';
const BOOT_CURRENT = 'boot-current';
const BOOT_AFTER_RESTART = 'boot-after-restart';
const RUNNING_HOST: WorkerHost = {
  name: 'worker-a',
  address: '192.0.2.10',
  port: 22,
  user: 'tdpm',
  tdpmBin: 'tdpm',
};
const OTHER_HOST: WorkerHost = {
  name: 'worker-b',
  address: '192.0.2.11',
  port: 22,
  user: 'tdpm',
  tdpmBin: 'tdpm',
};
const HOSTS = [RUNNING_HOST, OTHER_HOST];
const REJECTION_PREFIX = 'Auto Status Check: REJECTED';

const createIssue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'user/repo',
  number: 10,
  title: 'Test Issue',
  state: 'OPEN',
  status: 'Preparation',
  story: 'Default Story',
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: ISSUE_URL,
  assignees: [],
  labels: [],
  org: 'user',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(),
  author: '',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  ...overrides,
});

const createProject = (): Project => ({
  id: 'project-1',
  url: PROJECT_URL,
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status-field-id',
    statuses: [
      {
        id: AWAITING_WORKSPACE_ID,
        name: 'Awaiting Workspace',
        color: 'GRAY',
        description: '',
      },
      {
        id: PREPARATION_ID,
        name: 'Preparation',
        color: 'YELLOW',
        description: '',
      },
      { id: '3', name: 'Done', color: 'GREEN', description: '' },
      { id: '4', name: 'Awaiting Owner', color: 'GREEN', description: '' },
      {
        id: FAILED_PREPARATION_ID,
        name: 'Failed Preparation',
        color: 'RED',
        description: '',
      },
    ],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'Story',
    fieldId: 'story-field-id',
    databaseId: 1,
    stories: [
      { id: 'story-1', name: 'Default Story', color: 'GRAY', description: '' },
    ],
    workflowManagementStory: { id: 'wf-1', name: 'Workflow Management' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
});

const awLaunch = (
  overrides: Partial<WorkerHostAwLaunch> = {},
): WorkerHostAwLaunch => ({
  launchId: 'launch-1',
  issueUrl: ISSUE_URL,
  bootId: BOOT_CURRENT,
  pid: 4321,
  pidStartTime: '900001',
  liveProcessStartTime: '900001',
  endedAt: null,
  endReason: null,
  exitCode: null,
  logLastModifiedEpochSeconds: NOW - 60,
  ...overrides,
});

const reachable = (
  overrides: Partial<
    Extract<WorkerHostLivenessReading, { kind: 'reachable' }>
  > = {},
): WorkerHostLivenessReading => ({
  kind: 'reachable',
  bootId: BOOT_CURRENT,
  nowEpochSeconds: NOW,
  launches: [],
  runningIssueUrls: [],
  ...overrides,
});

const unreachable: WorkerHostLivenessReading = {
  kind: 'unknown',
  reason: 'ssh exited with 255',
};

const record = (
  overrides: Partial<WorkerLaunchRecord> & { hostName?: string | null } = {},
): WorkerLaunchRecord => {
  const base: WorkerLaunchRecord = {
    launchId: 'launch-1',
    issueUrl: ISSUE_URL,
    hostName: RUNNING_HOST.name,
    hostBootId: null,
    launchedAt: new Date(NOW * 1000 - 3600 * 1000).toISOString(),
    oauthTokenName: 'token-a',
    settlement: null,
  };
  return { ...base, ...overrides };
};

type Harness = {
  useCase: RevertOrphanedPreparationUseCase;
  statusWrites: Array<{ issueUrl: string; statusId: string }>;
  comments: string[];
  records: Map<string, WorkerLaunchRecord>;
  hostStates: Map<string, WorkerHostLivenessReading>;
  hostReadCount: { value: number };
  commandRunnerCalls: { value: number };
  localProcessIsAlive: { value: boolean };
  throwOnStatusUpdate: { value: boolean };
  setPriorComments: (comments: string[]) => void;
};

type Constructor = typeof RevertOrphanedPreparationUseCase;
type ProjectRepositoryParam = ConstructorParameters<Constructor>[0];
type IssueRepositoryParam = ConstructorParameters<Constructor>[1];
type IssueCommentRepositoryParam = ConstructorParameters<Constructor>[2];
type LocalCommandRunnerParam = ConstructorParameters<Constructor>[3];

const createHarness = (initialRecords: WorkerLaunchRecord[]): Harness => {
  const statusWrites: Array<{ issueUrl: string; statusId: string }> = [];
  const comments: string[] = [];
  const records = new Map(initialRecords.map((r) => [r.launchId, r]));
  const hostStates = new Map<string, WorkerHostLivenessReading>();
  const hostReadCount = { value: 0 };
  const commandRunnerCalls = { value: 0 };
  const localProcessIsAlive = { value: false };
  const throwOnStatusUpdate = { value: false };
  let priorComments: string[] = [];
  const issue = createIssue();
  const projectRepository: ProjectRepositoryParam = {
    findProjectIdByUrl: async () => 'project-1',
    getProject: async () => createProject(),
  };
  const issueRepository: IssueRepositoryParam = {
    getAllIssues: async () => ({
      project: createProject(),
      issues: [issue],
      cacheUsed: false,
    }),
    updateStatus: async (_project, updated, statusId) => {
      if (throwOnStatusUpdate.value) {
        throw new Error('status update failed');
      }
      statusWrites.push({ issueUrl: updated.url, statusId });
    },
    findRelatedOpenPRs: async () => [],
    get: async () => issue,
    searchIssue: async () => [],
    createNewIssue: async () => 42,
    createCommentByUrl: async () => {
      throw new Error('createCommentByUrl is not expected in these scenarios');
    },
    getIssueOrPullRequestComments: async () => [],
    addIssueToProject: async () => '',
    updateStoryByProjectItemId: async () => undefined,
    getLatestReopenedEventAt: async () => null,
    closeIssueByUrl: async () => undefined,
  };
  const issueCommentRepository: IssueCommentRepositoryParam = {
    getCommentsFromIssue: async () =>
      priorComments.map((content) => ({
        author: 'user',
        content,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      })),
    createComment: async (_issue, body) => {
      comments.push(body);
    },
  };
  const localCommandRunner: LocalCommandRunnerParam = {
    runCommand: async () => {
      commandRunnerCalls.value++;
      return {
        stdout: '',
        stderr: '',
        exitCode: localProcessIsAlive.value ? 0 : 1,
      };
    },
    spawnInteractive: () => undefined,
  };
  const fleetLaunch: FleetLaunchDependencies = {
    workerLaunchRecordRepository: {
      listRecords: async () => [...records.values()],
      createRecord: async (r) => {
        records.set(r.launchId, r);
      },
      settleRecord: async (
        launchId: string,
        settlement: WorkerLaunchSettlement,
      ) => {
        const current = records.get(launchId);
        if (current === undefined) throw new Error(`no record ${launchId}`);
        records.set(launchId, { ...current, settlement });
      },
      recordLaunchHost: async () => undefined,
    },
    workerLaunchLivenessRepository: {
      readLaunchLiveness: async (host: WorkerHost) => {
        hostReadCount.value++;
        return hostStates.get(host.name) ?? unreachable;
      },
    },
  };
  const useCase = new RevertOrphanedPreparationUseCase(
    projectRepository,
    issueRepository,
    issueCommentRepository,
    localCommandRunner,
    undefined,
    fleetLaunch,
  );
  return {
    useCase,
    statusWrites,
    comments,
    records,
    hostStates,
    hostReadCount,
    commandRunnerCalls,
    localProcessIsAlive,
    throwOnStatusUpdate,
    setPriorComments: (next) => {
      priorComments = next;
    },
  };
};

const runRevert = (harness: Harness) =>
  harness.useCase.run({
    projectUrl: PROJECT_URL,
    preparationProcessCheckCommand: 'unused-when-fleet-hosts-are-configured',
    thresholdForAutoReject: 3,
    awLogStaleThresholdMinutes: STALE_THRESHOLD_MINUTES,
    workerHosts: HOSTS,
  });

describe('RevertOrphanedPreparationUseCase with fleet launch records', () => {
  it('returns a launch to Awaiting Workspace without a rejection comment when the host restarted, and never counts it as a failure', async () => {
    const harness = createHarness([record()]);
    harness.hostStates.set(
      RUNNING_HOST.name,
      reachable({ bootId: BOOT_AFTER_RESTART, launches: [awLaunch()] }),
    );

    await runRevert(harness);

    expect(harness.statusWrites).toEqual([
      { issueUrl: ISSUE_URL, statusId: AWAITING_WORKSPACE_ID },
    ]);
    expect(harness.comments).toHaveLength(1);
    expect(harness.comments[0].startsWith(REJECTION_PREFIX)).toBe(false);
    expect(harness.records.get('launch-1')?.settlement).toBe(
      'fleetInterrupted',
    );
    expect(harness.commandRunnerCalls.value).toBe(0);
  });

  it('keeps Failed Preparation at zero across three main restarts during one task, returning each launch to Awaiting Workspace', async () => {
    const harness = createHarness([]);
    const launchIds = ['launch-1', 'launch-2', 'launch-3'];
    for (const [index, launchId] of launchIds.entries()) {
      harness.records.set(
        launchId,
        record({
          launchId,
          launchedAt: new Date(
            NOW * 1000 - (3 - index) * 600_000,
          ).toISOString(),
        }),
      );
      harness.hostStates.set(
        RUNNING_HOST.name,
        reachable({
          bootId: `${BOOT_AFTER_RESTART}-${index}`,
          launches: [awLaunch({ launchId, bootId: BOOT_CURRENT })],
        }),
      );
      await runRevert(harness);
    }

    expect(harness.statusWrites.map((write) => write.statusId)).toEqual([
      AWAITING_WORKSPACE_ID,
      AWAITING_WORKSPACE_ID,
      AWAITING_WORKSPACE_ID,
    ]);
    expect(
      harness.statusWrites.some(
        (write) => write.statusId === FAILED_PREPARATION_ID,
      ),
    ).toBe(false);
    expect(
      harness.comments.some((body) => body.startsWith(REJECTION_PREFIX)),
    ).toBe(false);
  });

  it('keeps a live worker on the remote host in Preparation with no status change, while the main host restarts', async () => {
    const harness = createHarness([record()]);
    harness.hostStates.set(
      RUNNING_HOST.name,
      reachable({ launches: [awLaunch()] }),
    );

    await runRevert(harness);

    expect(harness.statusWrites).toEqual([]);
    expect(harness.comments).toEqual([]);
    expect(harness.records.get('launch-1')?.settlement).toBeNull();
  });

  it('keeps a records-less issue in Preparation when the local worker process is alive', async () => {
    const harness = createHarness([]);
    harness.localProcessIsAlive.value = true;
    harness.hostStates.set(RUNNING_HOST.name, reachable());
    harness.hostStates.set(OTHER_HOST.name, reachable());

    await runRevert(harness);

    expect(harness.statusWrites).toEqual([]);
    expect(harness.comments).toEqual([]);
    expect(harness.commandRunnerCalls.value).toBe(1);
  });

  it('searches a record-less launch on the local host and every remote host', async () => {
    const harness = createHarness([]);
    harness.hostStates.set('local', reachable());
    harness.hostStates.set(RUNNING_HOST.name, reachable());
    harness.hostStates.set(OTHER_HOST.name, reachable());

    await runRevert(harness);

    expect(harness.hostReadCount.value).toBe(HOSTS.length + 1);
    expect(harness.statusWrites).toEqual([
      { issueUrl: ISSUE_URL, statusId: AWAITING_WORKSPACE_ID },
    ]);
  });

  it('leaves a record-less launch unchanged when any searched host is unreadable', async () => {
    const harness = createHarness([]);
    harness.hostStates.set('local', reachable());
    harness.hostStates.set(RUNNING_HOST.name, reachable());
    harness.hostStates.set(OTHER_HOST.name, unreachable);

    await runRevert(harness);

    expect(harness.hostReadCount.value).toBe(HOSTS.length + 1);
    expect(harness.statusWrites).toEqual([]);
    expect(harness.comments).toEqual([]);
  });

  it('changes no status and restarts nothing when the host cannot be reached over ssh', async () => {
    const harness = createHarness([record()]);
    harness.hostStates.set(RUNNING_HOST.name, unreachable);

    await runRevert(harness);

    expect(harness.statusWrites).toEqual([]);
    expect(harness.comments).toEqual([]);
    expect(harness.commandRunnerCalls.value).toBe(0);
    expect(harness.records.get('launch-1')?.settlement).toBeNull();
  });

  it('does not count refused launches toward Failed Preparation across ten sessions', async () => {
    const harness = createHarness([]);
    for (let session = 0; session < 10; session++) {
      const launchId = `refused-${session}`;
      harness.records.set(
        launchId,
        record({
          launchId,
          launchedAt: new Date(
            NOW * 1000 - (10 - session) * 60_000,
          ).toISOString(),
        }),
      );
      harness.hostStates.set(
        RUNNING_HOST.name,
        reachable({
          launches: [
            awLaunch({
              launchId,
              endedAt: '2027-01-15T07:55:00Z',
              endReason: 'launchRefused',
              exitCode: 75,
            }),
          ],
        }),
      );
      await runRevert(harness);
    }

    expect(harness.statusWrites).toHaveLength(10);
    expect(
      harness.statusWrites.every(
        (write) => write.statusId === AWAITING_WORKSPACE_ID,
      ),
    ).toBe(true);
    expect(
      harness.comments.some((body) => body.startsWith(REJECTION_PREFIX)),
    ).toBe(false);
  });

  it.each([['admission-waiting', null, null]] as const)(
    'does not count a %s launch when worker hosts are passed',
    async (_name, endReason, exitCode) => {
      const harness = createHarness([record()]);
      harness.hostStates.set(
        RUNNING_HOST.name,
        reachable(
          endReason === null
            ? { runningIssueUrls: [ISSUE_URL] }
            : {
                launches: [
                  awLaunch({
                    endedAt: '2027-01-15T07:55:00Z',
                    endReason,
                    exitCode,
                  }),
                ],
              },
        ),
      );

      await runRevert(harness);

      expect(harness.statusWrites).toEqual([
        { issueUrl: ISSUE_URL, statusId: AWAITING_WORKSPACE_ID },
      ]);
      expect(
        harness.comments.some((body) => body.startsWith(REJECTION_PREFIX)),
      ).toBe(false);
      expect(harness.records.get('launch-1')?.settlement).toBe(
        endReason === null ? null : 'fleetInterrupted',
      );
    },
  );

  it('counts a task-caused worker failure toward Failed Preparation at the threshold', async () => {
    const harness = createHarness([record()]);
    harness.setPriorComments([
      `${REJECTION_PREFIX}\n- ORPHANED_PREPARATION`,
      `${REJECTION_PREFIX}\n- ORPHANED_PREPARATION`,
    ]);
    harness.hostStates.set(
      RUNNING_HOST.name,
      reachable({
        launches: [
          awLaunch({
            endedAt: '2027-01-15T07:55:00Z',
            endReason: 'workerExited',
            exitCode: 1,
          }),
        ],
      }),
    );

    await runRevert(harness);

    expect(harness.statusWrites).toEqual([
      { issueUrl: ISSUE_URL, statusId: FAILED_PREPARATION_ID },
    ]);
    expect(harness.records.get('launch-1')?.settlement).toBe('failedCounted');
  });

  it('keeps a failed worker record open when the status update throws, so the next run judges it again', async () => {
    const harness = createHarness([record()]);
    harness.throwOnStatusUpdate.value = true;
    harness.hostStates.set(
      RUNNING_HOST.name,
      reachable({
        launches: [
          awLaunch({
            endedAt: '2027-01-15T07:55:00Z',
            endReason: 'workerExited',
            exitCode: 1,
          }),
        ],
      }),
    );

    await expect(runRevert(harness)).rejects.toThrow('status update failed');
    expect(harness.records.get('launch-1')?.settlement).toBeNull();

    harness.throwOnStatusUpdate.value = false;
    await runRevert(harness);

    expect(harness.statusWrites).toEqual([
      { issueUrl: ISSUE_URL, statusId: AWAITING_WORKSPACE_ID },
    ]);
    expect(harness.records.get('launch-1')?.settlement).toBe('failedCounted');
  });

  it('counts one worker end once: a remote worker that ends after a main restart is settled and not counted again', async () => {
    const harness = createHarness([record()]);
    harness.hostStates.set(
      RUNNING_HOST.name,
      reachable({ launches: [awLaunch()] }),
    );
    await runRevert(harness);
    expect(harness.comments).toEqual([]);

    harness.hostStates.set(
      RUNNING_HOST.name,
      reachable({
        launches: [
          awLaunch({
            endedAt: '2027-01-15T07:55:00Z',
            endReason: 'workerExited',
            exitCode: 0,
          }),
        ],
      }),
    );
    await runRevert(harness);
    await runRevert(harness);

    const rejections = harness.comments.filter((body) =>
      body.startsWith(REJECTION_PREFIX),
    );
    expect(rejections).toHaveLength(1);
    expect(harness.records.get('launch-1')?.settlement).toBe('failedCounted');
  });

  it('reads each configured host once per run, one connection per host', async () => {
    const harness = createHarness([record()]);
    harness.hostStates.set(
      RUNNING_HOST.name,
      reachable({ launches: [awLaunch()] }),
    );

    await runRevert(harness);

    expect(harness.hostReadCount.value).toBe(HOSTS.length);
  });

  it('checks the local host even when the worker host list is empty', async () => {
    const harness = createHarness([]);
    harness.hostStates.set(
      'local',
      reachable({ runningIssueUrls: [ISSUE_URL] }),
    );

    await harness.useCase.run({
      projectUrl: PROJECT_URL,
      preparationProcessCheckCommand: 'unused-when-fleet-hosts-are-configured',
      thresholdForAutoReject: 3,
      awLogStaleThresholdMinutes: STALE_THRESHOLD_MINUTES,
      workerHosts: [],
    });

    expect(harness.hostReadCount.value).toBe(1);
    expect(harness.statusWrites).toEqual([]);
  });

  it('returns a launch whose record host was removed from the host list without counting it', async () => {
    const harness = createHarness([record({ hostName: 'retired-host' })]);

    await harness.useCase.run({
      projectUrl: PROJECT_URL,
      preparationProcessCheckCommand: 'unused',
      thresholdForAutoReject: 3,
      workerHosts: HOSTS,
    });

    expect(harness.statusWrites).toEqual([
      { issueUrl: ISSUE_URL, statusId: AWAITING_WORKSPACE_ID },
    ]);
    expect(
      harness.comments.some((body) => body.startsWith(REJECTION_PREFIX)),
    ).toBe(false);
    expect(harness.records.get('launch-1')?.settlement).toBe(
      'fleetInterrupted',
    );
  });
});
