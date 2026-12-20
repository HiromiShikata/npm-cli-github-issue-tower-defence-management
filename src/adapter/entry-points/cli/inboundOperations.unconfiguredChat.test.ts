import fs from 'fs';
import os from 'os';
import path from 'path';
import type { InboundIssueStatusRepository } from '../../../domain/usecases/adapter-interfaces/InboundIssueStatusRepository';
import { runInboundInterimReplyTimer } from './inboundOperations';

jest.mock('googleapis', () => ({
  google: {
    auth: { JWT: jest.fn() },
    chat: jest.fn(() => ({
      spaces: {
        get: jest.fn(async () => ({ data: { spaceType: 'SPACE' } })),
      },
    })),
  },
}));

const nowIso = '2026-12-20T00:00:00Z';
const reservationUrl = 'https://github.com/o/r/issues/12';

const writeFixture = (
  spaceName: string,
  answerThreadKey: string,
  delegationConfigured: boolean,
): string => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'inbound-unconfigured-chat-'),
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
          threadKey: `spaces/${spaceName}/threads/T1`,
          receivedAtIso: '2026-12-19T00:00:00Z',
          dueAtIso: nowIso,
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(stateDirectoryPath, 'thread-answers.json'),
    JSON.stringify({
      answers: [
        {
          threadKey: answerThreadKey,
          answeredAtIso: '2026-12-19T12:00:00Z',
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
  serve:
    stateFilePath: '${path.join(directory, 'serve-state.json')}'
    sweepIntervalMinutes: 1
    stallThresholdMinutes: 1
    renewalMarginMinutes: 1
    gmail:
      mailboxAddress: mailbox@example.com
      topicName: topic
      subscriptionName: subscription
      serviceAccountKeyFilePath: /tmp/gmail-service-account.json
      userOAuthCredentialsFilePath: /tmp/gmail-oauth.json
      receivedLabelNames:
        recorded: recorded
        newTask: new-task
        noAction: no-action
    chat:
      mailboxUserName: mailbox@example.com
      subscriptionName: chat-subscription
      targetResource: //chat.googleapis.com/spaces/EXAMPLE
      eventType: google.workspace.chat.message.v1.created
      notificationTopicName: chat-topic
      subscriptionPullName: chat-pull
      serviceAccountKeyFilePath: /tmp/chat-service-account.json
      userOAuthCredentialsFilePath: /tmp/chat-oauth.json
${delegationConfigured ? '      chatServiceAccountKeyFilePath: /tmp/chat-delegated-service-account.json\n      chatDelegatedUserEmail: delegated@example.com\n' : ''}  projects:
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

const runWith = async (
  spaceName: string,
  answerThreadKey: string,
  delegationConfigured: boolean,
) => {
  const issueStatusRepository: InboundIssueStatusRepository = {
    readIssueStatus: async () => ({
      status: 'Awaiting Owner',
      isClosed: false,
    }),
    updateIssueStatus: async () => undefined,
  };
  return runInboundInterimReplyTimer(
    {
      configFilePath: writeFixture(
        spaceName,
        answerThreadKey,
        delegationConfigured,
      ),
      projectCode: 'example',
      dryRun: true,
      nowIso,
    },
    {
      taskRepository: { commentOnTask: async () => undefined },
      issueStatusRepository,
    },
  );
};

describe('runInboundInterimReplyTimer without chat delegation configuration', () => {
  it.each([
    {
      name: 'unconfigured chat space with an answer in another thread',
      reservationSpaceName: 'UNCONFIGURED',
      answerThreadKey: 'spaces/UNCONFIGURED/threads/T2',
      delegationConfigured: false,
    },
    {
      name: 'configured non-DM space with an answer in another thread',
      reservationSpaceName: 'NON_DM',
      answerThreadKey: 'spaces/NON_DM/threads/T2',
      delegationConfigured: true,
    },
  ])(
    'processes the due reservation for $name',
    async ({ reservationSpaceName, answerThreadKey, delegationConfigured }) => {
      const result = await runWith(
        reservationSpaceName,
        answerThreadKey,
        delegationConfigured,
      );
      expect(result).toEqual({
        woken: [
          {
            issueUrl: reservationUrl,
            threadKey: `spaces/${reservationSpaceName}/threads/T1`,
            previousStatus: 'Awaiting Owner',
            reason: 'interimReplyTimer',
            messageSource: null,
            recordedAtIso: '2026-12-19T00:00:00Z',
          },
        ],
        removed: [
          {
            issueUrl: reservationUrl,
            threadKey: `spaces/${reservationSpaceName}/threads/T1`,
            reason: 'noticePosted',
          },
        ],
        retained: [],
        failed: [],
      });
    },
  );
});
