import fs from 'fs';
import os from 'os';
import path from 'path';
import { runScheduleInboundInterimReply } from './inboundInterimReply';

const projectUrl = 'https://github.com/orgs/example/projects/1';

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
