import fs from 'fs';
import os from 'os';
import path from 'path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { InboundMessage } from '../../../domain/entities/inboundMessage/InboundMessage';
import type { Project } from '../../../domain/entities/Project';
import type { InboundTaskRepository } from '../../../domain/usecases/adapter-interfaces/InboundTaskRepository';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { LocalCommandRunner } from '../../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import {
  readInboundOperationsConfig,
  createServeIngestRecorder,
  runInboundTriageCheck,
  runWakeInboundRecordedIssues,
} from './inboundOperations';
import { inboundOpusCheckFingerprintOf } from '../../repositories/inboundOpusCheckFingerprintHash';
import { inboundOpusCheckFingerprintSourceOf } from '../../../domain/services/inboundMessage/inboundOpusCheckFingerprint';
import {
  buildInboundWorkNeedGateSystemPrompt,
  INBOUND_WORK_NEED_GATE_USER_PROMPT_TEMPLATE,
} from '../../../domain/services/inboundMessage/inboundWorkNeedGate';

const nowIso = '2026-12-13T02:00:00.000Z';
const projectUrl = 'https://github.com/orgs/example/projects/1';

const project: Project = {
  id: 'project-id',
  url: projectUrl,
  databaseId: 1,
  name: 'example',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      {
        id: 'awaiting-workspace-id',
        name: 'Awaiting Workspace',
        color: 'GRAY',
        description: '',
      },
    ],
  },
  nextActionDate: { name: 'Next Action Date', fieldId: 'next-date-field' },
  nextActionHour: {
    name: 'Next Action Hour',
    fieldId: 'next-hour-field',
    options: [],
  },
  story: null,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const issue: Issue = {
  nameWithOwner: 'example-org/example-tasks',
  number: 1,
  title: 'Open task',
  state: 'OPEN',
  status: 'Awaiting Owner',
  story: null,
  nextActionDate: new Date('2026-12-14T00:00:00.000Z'),
  nextActionHour: 10,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/example-org/example-tasks/issues/1',
  assignees: [],
  labels: [],
  org: 'example-org',
  repo: 'example-tasks',
  body: '',
  itemId: 'item-id',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-12-12T00:00:00.000Z'),
  author: 'example-user',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
};

const createFixture = (withWorkNeedGate = false) => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'inbound-operations-'),
  );
  const stateDirectoryPath = path.join(directory, 'state');
  fs.mkdirSync(stateDirectoryPath);
  const criteriaFilePath = path.join(directory, 'criteria.md');
  const rulesFilePath = path.join(directory, 'rules.md');
  const tokenListJsonPath = path.join(directory, 'tokens.json');
  const skillsDirectoryPath = path.join(directory, 'skills');
  if (withWorkNeedGate) fs.mkdirSync(skillsDirectoryPath);
  fs.writeFileSync(criteriaFilePath, 'criteria placeholder');
  fs.writeFileSync(rulesFilePath, 'rules placeholder');
  fs.writeFileSync(
    tokenListJsonPath,
    JSON.stringify([{ name: 'test', token: 'TRIAGE-OAUTH-TOKEN' }]),
  );
  const configFilePath = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    configFilePath,
    `claudeCodeOauthTokenListJsonPath: '${tokenListJsonPath}'
inboundMessageIngest:
  stateFilePath: '${path.join(directory, 'processed.json')}'
  stateDirectoryPath: '${stateDirectoryPath}'
  triage:
    model: claude-haiku-5-5
  opusCheck:
    model: claude-opus-5-5
    rulesFilePath: '${rulesFilePath}'
${
  withWorkNeedGate
    ? `  workNeedGate:
    model: gate-model
    skillsDirectoryPath: '${skillsDirectoryPath}'
`
    : ''
}  slack:
    botTokenFilePath: '${path.join(directory, 'slack-token')}'
    botUserId: U0EXAMPLE
    channelTypes: [private_channel]
  projects:
    - projectCode: example
      projectUrl: ${projectUrl}
      taskRepository: example-org/example-tasks
      criteriaFilePath: '${criteriaFilePath}'
      skipLabelIds: []
      newTaskLabelNames: [inbound-message]
`,
  );
  return { directory, stateDirectoryPath, configFilePath, skillsDirectoryPath };
};

const createState = (
  stateDirectoryPath: string,
  checkFingerprint = fingerprintForFixture('rules placeholder'),
) => {
  fs.writeFileSync(
    path.join(stateDirectoryPath, 'opus-check-state.json'),
    JSON.stringify({
      startedAtIso: '2026-12-13T00:00:00.000Z',
      checksCompleted: 0,
      lastCheckedAtIso: null,
      nextDueAtIso: '2026-12-13T01:00:00.000Z',
      stable: false,
      lastFailureAtIso: null,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      consumedRecordCount: 0,
      pendingFollowUps: [],
      pendingRuleFixTask: null,
      checkFingerprint,
    }),
  );
};

const fingerprintForFixture = (
  rulesText: string,
  gateSystemPrompt: string | null = null,
  gateModel: string | null = null,
): string =>
  inboundOpusCheckFingerprintOf(
    inboundOpusCheckFingerprintSourceOf({
      gateModel,
      gateSystemPrompt,
      gateUserPromptTemplate: INBOUND_WORK_NEED_GATE_USER_PROMPT_TEMPLATE,
      rulesText,
    }),
  );

const createTriageLog = (stateDirectoryPath: string) => {
  fs.writeFileSync(
    path.join(stateDirectoryPath, 'triage-log.json'),
    JSON.stringify({
      records: [
        {
          recordedAtIso: '2026-12-13T01:30:00.000Z',
          category: 'record',
          issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
          message: {
            messageId: 'message-1',
            channel: 'gmail',
            conversationId: 'conversation-1',
            senderAddress: 'sender@example.invalid',
            sentAtIso: '2026-12-13T01:29:00.000Z',
            subject: 'Subject',
            body: 'Body',
            labelIds: [],
            isSentByMailbox: false,
          },
        },
      ],
    }),
  );
};

type OpusCheckState = {
  lastCheckedAtIso: string | null;
  consumedRecordCount: number;
  pendingFollowUps: unknown[];
  pendingRuleFixTask: { title: string; body: string } | null;
  checkFingerprint?: string;
};

const isOpusCheckState = (value: unknown): value is OpusCheckState => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (!('lastCheckedAtIso' in value)) {
    return false;
  }
  if (!('consumedRecordCount' in value)) return false;
  if (!('pendingFollowUps' in value)) return false;
  if (!('pendingRuleFixTask' in value)) return false;
  if (
    'checkFingerprint' in value &&
    typeof value.checkFingerprint !== 'string'
  ) {
    return false;
  }
  return (
    (typeof value.lastCheckedAtIso === 'string' ||
      value.lastCheckedAtIso === null) &&
    typeof value.consumedRecordCount === 'number' &&
    Array.isArray(value.pendingFollowUps) &&
    (value.pendingRuleFixTask === null ||
      (typeof value.pendingRuleFixTask === 'object' &&
        value.pendingRuleFixTask !== null &&
        'title' in value.pendingRuleFixTask &&
        'body' in value.pendingRuleFixTask &&
        typeof value.pendingRuleFixTask.title === 'string' &&
        typeof value.pendingRuleFixTask.body === 'string'))
  );
};

const readOpusCheckState = (statePath: string): OpusCheckState => {
  const parsed: unknown = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  if (!isOpusCheckState(parsed)) {
    throw new Error('Invalid opus check state');
  }
  return parsed;
};

describe('inbound operation command wrappers', () => {
  test('serve ingest recorder persists thread-matched woken outcomes', async () => {
    const fixture = createFixture();
    const message: InboundMessage = {
      messageId: 'message-1',
      channel: 'gmail',
      conversationId: 'conversation-1',
      senderAddress: 'sender@example.invalid',
      senderDisplayName: null,
      sentAtIso: '2026-12-13T01:29:00.000Z',
      subject: 'Subject',
      body: 'Body',
      labelIds: [],
      isSentByMailbox: false,
    };

    await createServeIngestRecorder(fixture.configFilePath)({
      outcomes: [
        {
          messageKey: 'gmail:message-1',
          outcome: 'threadMatchedWoken',
          issueUrl: issue.url,
          createdTask: false,
        },
      ],
      messages: [message],
      nowIso: '2026-12-13T01:30:00.000Z',
    });

    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(fixture.stateDirectoryPath, 'wake-pending.json'),
          'utf8',
        ),
      ),
    ).toEqual({
      pending: [
        {
          issueUrl: issue.url,
          recordedAtIso: '2026-12-13T01:30:00.000Z',
          reason: 'threadMatchedWoken',
          messageSource: { channel: 'gmail', messageId: 'message-1' },
        },
      ],
    });
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(fixture.stateDirectoryPath, 'triage-log.json'),
          'utf8',
        ),
      ),
    ).toEqual({
      records: [
        expect.objectContaining({ category: 'action', issueUrl: issue.url }),
      ],
    });
  });

  test.each([
    [
      'missing inboundMessageIngest',
      'other: value\n',
      'config file must have an inboundMessageIngest section',
    ],
    [
      'missing opusCheck',
      `inboundMessageIngest:
  stateDirectoryPath: /tmp/state
  triage:
    model: claude-haiku-5-5
  projects:
    - projectCode: example
      projectUrl: ${projectUrl}
      taskRepository: example-org/example-tasks
      criteriaFilePath: /tmp/criteria.md
      skipLabelIds: []
      newTaskLabelNames: [inbound-message]
`,
      'opusCheck must be an object',
    ],
  ])('rejects %s', (_name, yaml, errorText) => {
    const fixture = createFixture();
    fs.writeFileSync(fixture.configFilePath, yaml);
    expect(() => readInboundOperationsConfig(fixture.configFilePath)).toThrow(
      errorText,
    );
  });

  test('dry-run wake reports the wake without writing or mutating repositories', async () => {
    const fixture = createFixture();
    const pendingPath = path.join(
      fixture.stateDirectoryPath,
      'wake-pending.json',
    );
    fs.writeFileSync(
      pendingPath,
      JSON.stringify({
        pending: [
          { issueUrl: issue.url, recordedAtIso: '2026-12-13T00:30:00.000Z' },
        ],
      }),
    );
    const before = fs.readFileSync(pendingPath);
    const issueRepository = mock<IssueRepository>();
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [issue],
      project,
      cacheUsed: false,
    });
    const projectRepository = mock<ProjectRepository>();
    projectRepository.findProjectIdByUrl.mockResolvedValue(project.id);
    projectRepository.getProject.mockResolvedValue(project);

    const result = await runWakeInboundRecordedIssues(
      {
        configFilePath: fixture.configFilePath,
        projectCode: 'example',
        dryRun: true,
        nowIso,
      },
      { issueRepository, projectRepository },
    );

    expect(result.woken).toEqual([
      {
        issueUrl: issue.url,
        previousStatus: 'Awaiting Owner',
        reason: null,
        messageSource: null,
        recordedAtIso: '2026-12-13T00:30:00.000Z',
      },
    ]);
    expect(issueRepository.updateStatus).not.toHaveBeenCalled();
    expect(issueRepository.clearProjectField).not.toHaveBeenCalled();
    expect(fs.readFileSync(pendingPath)).toEqual(before);
  });

  test('non-dry-run wake updates status and removes the due pending entry', async () => {
    const fixture = createFixture();
    const pendingPath = path.join(
      fixture.stateDirectoryPath,
      'wake-pending.json',
    );
    fs.writeFileSync(
      pendingPath,
      JSON.stringify({
        pending: [
          { issueUrl: issue.url, recordedAtIso: '2026-12-13T00:30:00.000Z' },
        ],
      }),
    );
    const issueRepository = mock<IssueRepository>();
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [issue],
      project,
      cacheUsed: false,
    });
    const projectRepository = mock<ProjectRepository>();
    projectRepository.findProjectIdByUrl.mockResolvedValue(project.id);
    projectRepository.getProject.mockResolvedValue(project);

    const result = await runWakeInboundRecordedIssues(
      {
        configFilePath: fixture.configFilePath,
        projectCode: 'example',
        dryRun: false,
        nowIso,
      },
      { issueRepository, projectRepository },
    );

    expect(result.woken).toEqual([
      {
        issueUrl: issue.url,
        previousStatus: 'Awaiting Owner',
        reason: null,
        messageSource: null,
        recordedAtIso: '2026-12-13T00:30:00.000Z',
      },
    ]);
    expect(issueRepository.updateStatus).toHaveBeenCalledTimes(1);
    expect(issueRepository.updateStatus).toHaveBeenCalledWith(
      project,
      issue,
      'awaiting-workspace-id',
    );
    expect(JSON.parse(fs.readFileSync(pendingPath, 'utf8'))).toEqual({
      pending: [],
    });
  });

  test.each([true, false])(
    'triage check dryRun=%s calls Claude and persists state only when not dry-run',
    async (dryRun) => {
      const fixture = createFixture();
      createState(fixture.stateDirectoryPath);
      createTriageLog(fixture.stateDirectoryPath);
      const statePath = path.join(
        fixture.stateDirectoryPath,
        'opus-check-state.json',
      );
      const stateBefore = fs.readFileSync(statePath);
      const runCommand = jest.fn().mockResolvedValue({
        stdout: JSON.stringify({
          result: JSON.stringify([
            {
              messageId: 'message-1',
              correctCategory: 'action',
              correctIssueUrl: null,
              reason: 'The record should be actionable',
            },
          ]),
          usage: { input_tokens: 3, output_tokens: 2 },
        }),
        stderr: '',
        exitCode: 0,
      });
      const commandRunner: LocalCommandRunner = {
        runCommand,
        spawnInteractive: jest.fn(),
      };
      const commentOnTask = jest.fn();
      const createTask = jest.fn();
      const taskRepository: InboundTaskRepository = {
        searchOpenTasksMentioning: jest.fn(),
        searchOpenTasksRecordingConversation: jest.fn(),
        findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
        commentOnTask,
        createTask,
      };

      const result = await runInboundTriageCheck(
        {
          configFilePath: fixture.configFilePath,
          projectCode: 'example',
          dryRun,
          nowIso,
        },
        { commandRunner, taskRepository },
      );

      expect(result.kind).toBe('checked');
      expect(runCommand).toHaveBeenCalledTimes(1);
      expect(runCommand).toHaveBeenCalledWith(
        'claude',
        expect.any(Array),
        expect.objectContaining({
          env: { CLAUDE_CODE_OAUTH_TOKEN: 'TRIAGE-OAUTH-TOKEN' },
        }),
      );
      if (dryRun) {
        expect(commentOnTask).not.toHaveBeenCalled();
        expect(createTask).not.toHaveBeenCalled();
      }
      expect(fs.existsSync(statePath)).toBe(true);
      if (dryRun) {
        expect(fs.readFileSync(statePath)).toEqual(stateBefore);
      } else {
        expect(readOpusCheckState(statePath).lastCheckedAtIso).toBe(nowIso);
      }
    },
  );

  test('runs a due check when the stored fingerprint matches the current inputs', async () => {
    const fixture = createFixture();
    createState(fixture.stateDirectoryPath);
    createTriageLog(fixture.stateDirectoryPath);
    const statePath = path.join(
      fixture.stateDirectoryPath,
      'opus-check-state.json',
    );
    const state = readOpusCheckState(statePath);
    state.checkFingerprint = fingerprintForFixture(
      fs.readFileSync(path.join(fixture.directory, 'rules.md'), 'utf8'),
    );
    fs.writeFileSync(statePath, JSON.stringify(state));
    const runCommand = jest.fn().mockResolvedValue({
      stdout: JSON.stringify({
        result: JSON.stringify([]),
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      stderr: '',
      exitCode: 0,
    });
    const result = await runInboundTriageCheck(
      {
        configFilePath: fixture.configFilePath,
        projectCode: 'example',
        dryRun: true,
        nowIso,
      },
      {
        commandRunner: { runCommand, spawnInteractive: jest.fn() },
        taskRepository: mock<InboundTaskRepository>(),
      },
    );
    expect(result.kind).toBe('checked');
    expect(runCommand).toHaveBeenCalledTimes(1);
  });

  test('stops before Opus when the rules fingerprint changes', async () => {
    const fixture = createFixture();
    createState(fixture.stateDirectoryPath);
    const statePath = path.join(
      fixture.stateDirectoryPath,
      'opus-check-state.json',
    );
    const state = readOpusCheckState(statePath);
    state.checkFingerprint = fingerprintForFixture('old rules');
    fs.writeFileSync(statePath, JSON.stringify(state));
    const runCommand = jest.fn();
    const result = await runInboundTriageCheck(
      {
        configFilePath: fixture.configFilePath,
        projectCode: 'example',
        dryRun: true,
        nowIso,
      },
      {
        commandRunner: { runCommand, spawnInteractive: jest.fn() },
        taskRepository: mock<InboundTaskRepository>(),
      },
    );
    expect(result).toEqual({
      kind: 'notDue',
      nextDueAtIso: '2026-12-13T03:00:00.000Z',
    });
    expect(runCommand).not.toHaveBeenCalled();
  });

  test('does not reset when a configured gate skill description changes', async () => {
    const fixture = createFixture(true);
    const criteriaText = fs.readFileSync(
      path.join(fixture.directory, 'criteria.md'),
      'utf8',
    );
    createState(
      fixture.stateDirectoryPath,
      fingerprintForFixture(
        'rules placeholder',
        buildInboundWorkNeedGateSystemPrompt('', criteriaText),
        'gate-model',
      ),
    );
    createTriageLog(fixture.stateDirectoryPath);
    const skillPath = path.join(
      fixture.skillsDirectoryPath,
      'sample-skill',
      'SKILL.md',
    );
    fs.mkdirSync(path.dirname(skillPath));
    fs.writeFileSync(skillPath, 'description: initial duty');
    fs.writeFileSync(skillPath, 'description: changed duty');
    const runCommand = jest
      .fn()
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: JSON.stringify({
            workNeeded: true,
            duty: 'sample-skill',
            reason: 'new work',
          }),
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        stderr: '',
        exitCode: 0,
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          result: JSON.stringify([]),
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        stderr: '',
        exitCode: 0,
      });

    const result = await runInboundTriageCheck(
      {
        configFilePath: fixture.configFilePath,
        projectCode: 'example',
        dryRun: true,
        nowIso,
      },
      {
        commandRunner: { runCommand, spawnInteractive: jest.fn() },
        taskRepository: mock<InboundTaskRepository>(),
      },
    );

    expect(result.kind).toBe('checked');
    expect(runCommand).toHaveBeenCalledTimes(2);
  });

  test('resets before Opus when the configured gate criteria changes', async () => {
    const fixture = createFixture(true);
    const criteriaText = fs.readFileSync(
      path.join(fixture.directory, 'criteria.md'),
      'utf8',
    );
    createState(
      fixture.stateDirectoryPath,
      fingerprintForFixture(
        'rules placeholder',
        buildInboundWorkNeedGateSystemPrompt('', criteriaText),
        'gate-model',
      ),
    );
    createTriageLog(fixture.stateDirectoryPath);
    fs.writeFileSync(
      path.join(fixture.directory, 'criteria.md'),
      'changed criteria',
    );
    const runCommand = jest.fn();

    const result = await runInboundTriageCheck(
      {
        configFilePath: fixture.configFilePath,
        projectCode: 'example',
        dryRun: true,
        nowIso,
      },
      {
        commandRunner: { runCommand, spawnInteractive: jest.fn() },
        taskRepository: mock<InboundTaskRepository>(),
      },
    );

    expect(result).toEqual({
      kind: 'notDue',
      nextDueAtIso: '2026-12-13T03:00:00.000Z',
    });
    expect(runCommand).not.toHaveBeenCalled();
  });
});
