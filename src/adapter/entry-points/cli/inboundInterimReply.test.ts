import fs from 'fs';
import os from 'os';
import path from 'path';
import type { InboundMessageSource } from '../../../domain/entities/inboundMessage/InboundTriageRecord';
import { runScheduleInboundInterimReply } from './inboundInterimReply';

const projectUrl = 'https://github.com/orgs/example/projects/1';

const isPendingStateFile = (
  value: unknown,
): value is { pending: { messageSource?: unknown }[] } =>
  typeof value === 'object' &&
  value !== null &&
  'pending' in value &&
  Array.isArray(value.pending);

const createFixture = () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'inbound-interim-reply-'),
  );
  const stateDirectoryPath = path.join(directory, 'state');
  fs.mkdirSync(stateDirectoryPath);
  const criteriaFilePath = path.join(directory, 'criteria.md');
  const rulesFilePath = path.join(directory, 'rules.md');
  fs.writeFileSync(criteriaFilePath, 'criteria placeholder');
  fs.writeFileSync(rulesFilePath, 'rules placeholder');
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
    rulesFilePath: '${rulesFilePath}'
  slack: null
  projects:
    - projectCode: example
      projectUrl: ${projectUrl}
      taskRepository: example-org/example-tasks
      criteriaFilePath: '${criteriaFilePath}'
      skipLabelIds: []
      newTaskLabelNames: [inbound-message]
`,
  );
  return { directory, stateDirectoryPath, configFilePath };
};

const options = (
  configFilePath: string,
  overrides: Record<string, unknown> = {},
) => ({
  configFilePath,
  issueUrl: 'https://github.com/o/r/issues/12',
  threadKey: 'spaces/A/threads/T1',
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso: '2026-12-18T13:00:00Z',
  dryRun: false,
  ...overrides,
});

describe('runScheduleInboundInterimReply', () => {
  let fixture: ReturnType<typeof createFixture>;

  beforeEach(() => {
    fixture = createFixture();
  });

  afterEach(() => {
    fs.rmSync(fixture.directory, { recursive: true, force: true });
  });

  const pendingFile = () =>
    path.join(fixture.stateDirectoryPath, 'interim-reply-pending.json');

  it('upserts the reservation into interim-reply-pending.json when dryRun is not given', async () => {
    const result = await runScheduleInboundInterimReply(
      options(fixture.configFilePath),
    );
    expect(result.written).toBe(true);
    expect(JSON.parse(fs.readFileSync(pendingFile(), 'utf8'))).toEqual({
      pending: [
        {
          issueUrl: 'https://github.com/o/r/issues/12',
          threadKey: 'spaces/A/threads/T1',
          receivedAtIso: '2026-12-18T10:00:00Z',
          dueAtIso: '2026-12-18T13:00:00Z',
        },
      ],
    });
  });

  it('writes nothing and reports the entry when dryRun is given', async () => {
    const result = await runScheduleInboundInterimReply(
      options(fixture.configFilePath, { dryRun: true }),
    );
    expect(result.written).toBe(false);
    expect(result.entry.dueAtIso).toBe('2026-12-18T13:00:00Z');
    expect(fs.existsSync(pendingFile())).toBe(false);
  });

  const messageSourceCases: {
    label: string;
    overrides: { channel?: string; messageId?: string };
    expectedMessageSource: InboundMessageSource | undefined;
  }[] = [
    {
      label: 'both channel and messageId are given',
      overrides: { channel: 'gmail', messageId: 'm-1' },
      expectedMessageSource: { channel: 'gmail', messageId: 'm-1' },
    },
    {
      label: 'neither channel nor messageId is given',
      overrides: {},
      expectedMessageSource: undefined,
    },
  ];
  it.each(messageSourceCases)(
    'stores the expected message source when $label',
    async ({ overrides, expectedMessageSource }) => {
      await runScheduleInboundInterimReply(
        options(fixture.configFilePath, overrides),
      );
      const persisted: unknown = JSON.parse(
        fs.readFileSync(pendingFile(), 'utf8'),
      );
      if (!isPendingStateFile(persisted))
        throw new Error('pending state file has no pending array');
      const reservation = persisted.pending[0];
      if (expectedMessageSource === undefined) {
        expect(reservation).not.toHaveProperty('messageSource');
      } else {
        expect(reservation.messageSource).toEqual(expectedMessageSource);
      }
    },
  );

  it.each(['gmail', 'chat', 'slack'])(
    'accepts the valid channel %s with a messageId',
    async (channel) => {
      await expect(
        runScheduleInboundInterimReply(
          options(fixture.configFilePath, {
            channel,
            messageId: 'm-1',
          }),
        ),
      ).resolves.toMatchObject({ written: true });
    },
  );

  it.each([
    [
      'only channel is given',
      { channel: 'gmail' },
      '--messageId is required when --channel is given',
    ],
    [
      'only messageId is given',
      { messageId: 'm-1' },
      '--channel is required when --messageId is given',
    ],
    [
      'an invalid channel is given with messageId',
      { channel: 'email', messageId: 'm-1' },
      '--channel must be one of gmail, chat, slack',
    ],
  ])('rejects when %s', async (_label, overrides, expectedMessage) => {
    await expect(
      runScheduleInboundInterimReply(
        options(fixture.configFilePath, overrides),
      ),
    ).rejects.toThrow(expectedMessage);
    expect(fs.existsSync(pendingFile())).toBe(false);
  });

  it.each([
    ['an invalid dueAtIso', { dueAtIso: '2026-02-30T00:00:00Z' }, 'dueAtIso'],
    [
      'an invalid issue URL',
      { issueUrl: 'https://github.com/o/r/pull/12' },
      'issueUrl',
    ],
  ])(
    'exits with an error naming %s and writes nothing',
    async (_label, override, field) => {
      await expect(
        runScheduleInboundInterimReply(
          options(fixture.configFilePath, override),
        ),
      ).rejects.toThrow(field);
      expect(fs.existsSync(pendingFile())).toBe(false);
    },
  );
});
