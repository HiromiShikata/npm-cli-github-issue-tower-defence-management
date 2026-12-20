import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';
import type { InboundIssueStatusRepository } from '../../../domain/usecases/adapter-interfaces/InboundIssueStatusRepository';
import { runInboundInterimReplyTimer } from './inboundOperations';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-space-wiring-'));
const criteriaFilePath = path.join(directory, 'criteria.md');
fs.writeFileSync(criteriaFilePath, 'criteria');

const writeConfig = (
  chat: Record<string, unknown>,
  stateDirectoryPath = path.join(directory, 'state'),
): string => {
  fs.mkdirSync(stateDirectoryPath, { recursive: true });
  fs.writeFileSync(
    path.join(stateDirectoryPath, 'interim-reply-pending.json'),
    JSON.stringify({ pending: [] }),
  );
  const configFilePath = path.join(directory, `${Math.random()}.yaml`);
  fs.writeFileSync(
    configFilePath,
    YAML.stringify({
      inboundMessageIngest: {
        stateFilePath: path.join(directory, 'processed.json'),
        stateDirectoryPath,
        triage: { model: 'model' },
        opusCheck: { model: 'model', rulesFilePath: criteriaFilePath },
        ownerSenderIds: ['users/EXAMPLE_OWNER_ID'],
        ownerReplyTask: { bodyNote: 'note' },
        interimReply: { dueCommentTemplate: 'Due {dueAtIso}' },
        serve: { chat },
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/orgs/example/projects/1',
            taskRepository: 'example/tasks',
            criteriaFilePath,
            skipLabelIds: [],
            newTaskLabelNames: [],
          },
        ],
      },
    }),
  );
  return configFilePath;
};

const issueStatusRepository: InboundIssueStatusRepository = {
  readIssueStatus: async () => ({ status: 'Awaiting Owner', isClosed: false }),
  updateIssueStatus: async () => undefined,
};

afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

describe('runInboundInterimReplyTimer chat-space wiring', () => {
  it('constructs without reading a missing chat credential file', async () => {
    await expect(
      runInboundInterimReplyTimer(
        {
          configFilePath: writeConfig({
            mailboxUserName: 'mailbox.user@example.com',
            serviceAccountKeyFilePath: path.join(directory, 'missing-key.json'),
            userOAuthCredentialsFilePath: path.join(
              directory,
              'missing-oauth.json',
            ),
          }),
          projectCode: 'example',
          dryRun: true,
          nowIso: '2026-12-20T00:00:00Z',
        },
        {
          taskRepository: { commentOnTask: async () => undefined },
          issueStatusRepository,
        },
      ),
    ).resolves.toEqual({
      woken: [],
      removed: [],
      retained: [],
      failed: [],
    });
  });

  it('handles a non-DM reservation without reading the chat credential file', async () => {
    const stateDirectoryPath = path.join(directory, 'non-dm-state');
    fs.mkdirSync(stateDirectoryPath, { recursive: true });
    const configFilePath = writeConfig(
      {
        mailboxUserName: 'mailbox.user@example.com',
        serviceAccountKeyFilePath: path.join(directory, 'missing-key.json'),
        userOAuthCredentialsFilePath: path.join(
          directory,
          'missing-oauth.json',
        ),
      },
      stateDirectoryPath,
    );
    fs.writeFileSync(
      path.join(stateDirectoryPath, 'interim-reply-pending.json'),
      JSON.stringify({
        pending: [
          {
            issueUrl: 'https://github.com/o/r/issues/12',
            threadKey: 'spaces/EXAMPLE1/threads/A',
            receivedAtIso: '2026-12-19T00:00:00Z',
            dueAtIso: '2026-12-19T00:00:00Z',
          },
        ],
      }),
    );

    const result = await runInboundInterimReplyTimer(
      {
        configFilePath,
        projectCode: 'example',
        dryRun: true,
        nowIso: '2026-12-20T00:00:00Z',
      },
      {
        taskRepository: { commentOnTask: async () => undefined },
        issueStatusRepository,
      },
    );

    expect(result).toEqual({
      woken: [
        {
          issueUrl: 'https://github.com/o/r/issues/12',
          threadKey: 'spaces/EXAMPLE1/threads/A',
          previousStatus: 'Awaiting Owner',
          reason: 'interimReplyTimer',
          messageSource: null,
          recordedAtIso: '2026-12-19T00:00:00Z',
        },
      ],
      removed: [
        {
          issueUrl: 'https://github.com/o/r/issues/12',
          threadKey: 'spaces/EXAMPLE1/threads/A',
          reason: 'noticePosted',
        },
      ],
      retained: [],
      failed: [],
    });
  });
});
