import fs from 'fs';
import os from 'os';
import path from 'path';
import type { InboundIssueStatusRepository } from '../../../domain/usecases/adapter-interfaces/InboundIssueStatusRepository';
import { runInboundInterimReplyTimer } from './inboundOperations';

const nowIso = '2026-12-18T13:00:00Z';
const reservationUrl = 'https://github.com/o/r/issues/12';

const writeFixture = (liveLine: string, serveLine = '') => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'inbound-interim-timer-'),
  );
  const stateDirectoryPath = path.join(directory, 'state');
  fs.mkdirSync(stateDirectoryPath);
  const criteriaFilePath = path.join(directory, 'criteria.md');
  fs.writeFileSync(criteriaFilePath, 'criteria placeholder');
  fs.writeFileSync(
    path.join(stateDirectoryPath, 'interim-reply-pending.json'),
    JSON.stringify({
      pending: [
        {
          issueUrl: reservationUrl,
          threadKey: 'spaces/A/threads/T1',
          receivedAtIso: '2026-12-18T10:00:00Z',
          dueAtIso: '2026-12-18T13:00:00Z',
        },
      ],
    }),
  );
  const configFilePath = path.join(directory, 'config.yaml');
  fs.writeFileSync(
    configFilePath,
    `inboundMessageIngest:
  stateFilePath: '${path.join(directory, 'processed.json')}'
  stateDirectoryPath: '${stateDirectoryPath}'
  triage:
    model: claude-haiku-5-5
  opusCheck:
    model: claude-opus-5-5
    rulesFilePath: '${criteriaFilePath}'
  slack: null
  ownerSenderIds: [users/EXAMPLE_OWNER_ID]
  ownerReplyTask:
    bodyNote: Example note line
  interimReply:
    dueCommentTemplate: Example due at {dueAtIso}
${liveLine}${serveLine}  projects:
    - projectCode: example
      projectUrl: https://github.com/orgs/example/projects/1
      taskRepository: example-org/example-tasks
      criteriaFilePath: '${criteriaFilePath}'
      skipLabelIds: []
      newTaskLabelNames: [inbound-message]
`,
  );
  return configFilePath;
};

const runWith = async (liveLine: string, dryRun: boolean, serveLine = '') => {
  const commentOnTask = jest.fn(async () => undefined);
  const updateIssueStatus = jest.fn(async () => undefined);
  const issueStatusRepository: InboundIssueStatusRepository = {
    readIssueStatus: async () => ({
      status: 'Awaiting Owner',
      isClosed: false,
    }),
    updateIssueStatus,
  };
  const result = await runInboundInterimReplyTimer(
    {
      configFilePath: writeFixture(liveLine, serveLine),
      projectCode: 'example',
      dryRun,
      nowIso,
    },
    { taskRepository: { commentOnTask }, issueStatusRepository },
  );
  return { result, commentOnTask, updateIssueStatus };
};

describe('runInboundInterimReplyTimer live gate', () => {
  it.each([
    ['the live key is absent and no dry-run flag', '', false, false],
    ['live is false and no dry-run flag', '    live: false\n', false, false],
    ['live is true and no dry-run flag', '    live: true\n', false, true],
    [
      'live is true and the dry-run flag is given',
      '    live: true\n',
      true,
      false,
    ],
  ])(
    'writes to the task only when %s',
    async (_label, liveLine, dryRun, expectedWrites) => {
      const { result, commentOnTask, updateIssueStatus } = await runWith(
        liveLine,
        dryRun,
      );
      expect(result.removed).toEqual([
        {
          issueUrl: reservationUrl,
          threadKey: 'spaces/A/threads/T1',
          reason: 'noticePosted',
        },
      ]);
      expect(commentOnTask.mock.calls.length > 0).toBe(expectedWrites);
      expect(updateIssueStatus.mock.calls.length > 0).toBe(expectedWrites);
    },
  );
});

describe('runInboundInterimReplyTimer without a usable chat credential', () => {
  it('still posts the notice for a non-direct-message reservation when the serve section names a missing credential file', async () => {
    const { result, commentOnTask } = await runWith(
      '    live: true\n',
      false,
      '  serve: {}\n',
    );
    expect(result.failed).toEqual([]);
    expect(result.removed).toEqual([
      {
        issueUrl: reservationUrl,
        threadKey: 'spaces/A/threads/T1',
        reason: 'noticePosted',
      },
    ]);
    expect(commentOnTask).toHaveBeenCalledTimes(1);
  });
});
