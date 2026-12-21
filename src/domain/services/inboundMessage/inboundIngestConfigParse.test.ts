import { parseInboundIngestConfig } from './inboundIngestConfigParse';
import type { InboundIngestProjectConfig } from '../../entities/inboundMessage/InboundIngestConfig';

const meetingNotesSenderAddressesOf = (
  project: InboundIngestProjectConfig,
): string[] | undefined => project.meetingNotesSenderAddresses;

const validProject = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  criteriaFilePath: '/etc/example/criteria.md',
  skipLabelIds: ['Label_2'],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const validRaw = {
  stateFilePath: '/var/lib/example/inbound-state.json',
  triage: { model: 'claude-haiku-5-5' },
  projects: [validProject],
};

describe('parseInboundIngestConfig', () => {
  it('returns the parsed config for a valid document', () => {
    expect(parseInboundIngestConfig(validRaw)).toEqual({
      stateFilePath: '/var/lib/example/inbound-state.json',
      triageModel: 'claude-haiku-5-5',
      projects: [{ ...validProject, meetingNotesSenderAddresses: [] }],
    });
  });

  it('defaults the new-task rate limit when it is absent', () => {
    const projectWithoutRate = { ...validProject };
    const raw = { ...validRaw, projects: [projectWithoutRate] };
    expect(
      parseInboundIngestConfig(raw).projects[0].maxNewTasksPer10Minutes,
    ).toBe(5);
  });

  it('defaults new-task label rules when absent and parses valid rules', () => {
    expect(
      parseInboundIngestConfig(validRaw).projects[0].newTaskLabelRules,
    ).toEqual([]);
    expect(
      parseInboundIngestConfig({
        ...validRaw,
        projects: [
          {
            ...validProject,
            newTaskLabelRules: [
              {
                titleIncludesAny: ['voicemail', 'incoming call'],
                labelNames: ['chore', 'status:awaiting-workspace'],
              },
            ],
          },
        ],
      }).projects[0].newTaskLabelRules,
    ).toEqual([
      {
        titleIncludesAny: ['voicemail', 'incoming call'],
        labelNames: ['chore', 'status:awaiting-workspace'],
      },
    ]);
  });

  it('leaves the meeting notes document reader undefined when absent', () => {
    expect(parseInboundIngestConfig(validRaw).projects[0]).not.toHaveProperty(
      'meetingNotesDocumentReader',
    );
    expect(
      parseInboundIngestConfig(validRaw).projects[0].meetingNotesDocumentReader,
    ).toBeUndefined();
  });

  it('parses meeting notes sender addresses and defaults them to an empty list', () => {
    expect(
      meetingNotesSenderAddressesOf(
        parseInboundIngestConfig(validRaw).projects[0],
      ),
    ).toEqual([]);
    expect(
      meetingNotesSenderAddressesOf(
        parseInboundIngestConfig({
          ...validRaw,
          projects: [
            {
              ...validProject,
              meetingNotesSenderAddresses: [
                'notes@example.com',
                'second@example.com',
              ],
            },
          ],
        }).projects[0],
      ),
    ).toEqual(['notes@example.com', 'second@example.com']);
  });

  it.each([
    { name: 'non-array', value: 'notes@example.com' },
    { name: 'empty entry', value: [''] },
  ])(
    'rejects an invalid meetingNotesSenderAddresses value: $name',
    ({ value }) => {
      expect(() =>
        parseInboundIngestConfig({
          ...validRaw,
          projects: [{ ...validProject, meetingNotesSenderAddresses: value }],
        }),
      ).toThrow('inboundMessageIngest.projects[0].meetingNotesSenderAddresses');
    },
  );

  it.each([
    {
      reader: {
        kind: 'browserSession',
        cdpEndpointUrl: 'http://127.0.0.1:9222',
      },
    },
    {
      reader: {
        kind: 'browserSession',
        browserProfileName: 'example-profile',
        browserPortCommand: ['port-tool', '--profile-name'],
      },
    },
    {
      reader: {
        kind: 'googleDrive',
        serviceAccountKeyFilePath: '/credentials/drive-reader.json',
        mailboxAddress: 'mailbox@example.com',
      },
    },
  ])('parses a valid meeting notes document reader: $reader', ({ reader }) => {
    expect(
      parseInboundIngestConfig({
        ...validRaw,
        projects: [
          {
            ...validProject,
            meetingNotesDocumentReader: reader,
            meetingNotesSenderAddresses: [],
          },
        ],
      }).projects[0].meetingNotesDocumentReader,
    ).toEqual(reader);
  });

  it('rejects a meeting notes reader without an explicit sender list', () => {
    expect(() =>
      parseInboundIngestConfig({
        ...validRaw,
        projects: [
          {
            ...validProject,
            meetingNotesDocumentReader: {
              kind: 'browserSession',
              cdpEndpointUrl: 'http://127.0.0.1:9222',
            },
          },
        ],
      }),
    ).toThrow(
      'inboundMessageIngest.projects[0].meetingNotesSenderAddresses is required',
    );
  });

  it('keeps a project without a notes reader valid when the sender list is absent', () => {
    expect(
      parseInboundIngestConfig({ ...validRaw, projects: [validProject] })
        .projects[0].meetingNotesSenderAddresses,
    ).toEqual([]);
  });

  it.each([
    { name: 'unknown kind', reader: { kind: 'command' } },
    {
      name: 'both endpoint and profile',
      reader: {
        kind: 'browserSession',
        cdpEndpointUrl: 'http://127.0.0.1:9222',
        browserProfileName: 'example-profile',
        browserPortCommand: ['port-tool', '--profile-name'],
      },
    },
    {
      name: 'profile without a port command',
      reader: { kind: 'browserSession', browserProfileName: 'example-profile' },
    },
    {
      name: 'neither endpoint nor profile',
      reader: { kind: 'browserSession' },
    },
    {
      name: 'empty browser endpoint',
      reader: { kind: 'browserSession', cdpEndpointUrl: '  ' },
    },
    {
      name: 'missing mailbox address',
      reader: {
        kind: 'googleDrive',
        serviceAccountKeyFilePath: '/credentials/drive-reader.json',
      },
    },
    { name: 'non-object', reader: 'reader' },
  ])(
    'rejects an invalid meeting notes document reader: $name',
    ({ reader }) => {
      expect(() =>
        parseInboundIngestConfig({
          ...validRaw,
          projects: [{ ...validProject, meetingNotesDocumentReader: reader }],
        }),
      ).toThrow('inboundMessageIngest.projects[0].meetingNotesDocumentReader');
    },
  );

  it.each([
    {
      name: 'empty titleIncludesAny',
      newTaskLabelRules: [{ titleIncludesAny: [], labelNames: [] }],
    },
    {
      name: 'non-string titleIncludesAny entry',
      newTaskLabelRules: [
        { titleIncludesAny: ['voicemail', 1], labelNames: [] },
      ],
    },
  ])('rejects invalid new-task label rule: $name', ({ newTaskLabelRules }) => {
    expect(() =>
      parseInboundIngestConfig({
        ...validRaw,
        projects: [{ ...validProject, newTaskLabelRules }],
      }),
    ).toThrow('inboundMessageIngest.projects[0].newTaskLabelRules');
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '5', null])(
    'rejects invalid maxNewTasksPer10Minutes value %p with its path',
    (value) => {
      expect(() =>
        parseInboundIngestConfig({
          ...validRaw,
          projects: [{ ...validProject, maxNewTasksPer10Minutes: value }],
        }),
      ).toThrow('inboundMessageIngest.projects[0].maxNewTasksPer10Minutes');
    },
  );

  it.each([
    {
      name: 'non-object root',
      raw: 'text',
      message: 'inboundMessageIngest must be an object',
    },
    {
      name: 'missing triage',
      raw: { ...validRaw, triage: undefined },
      message: 'inboundMessageIngest.triage must be an object',
    },
    {
      name: 'empty projects',
      raw: { ...validRaw, projects: [] },
      message: 'inboundMessageIngest.projects must be a non-empty array',
    },
    {
      name: 'repository without owner',
      raw: {
        ...validRaw,
        projects: [{ ...validProject, taskRepository: 'just-a-name' }],
      },
      message:
        'inboundMessageIngest.projects[0].taskRepository must be owner/repo',
    },
    {
      name: 'skip label that is not a string',
      raw: {
        ...validRaw,
        projects: [{ ...validProject, skipLabelIds: [1] }],
      },
      message:
        'inboundMessageIngest.projects[0].skipLabelIds must be an array of non-empty strings',
    },
    {
      name: 'duplicate project code',
      raw: { ...validRaw, projects: [validProject, validProject] },
      message: 'duplicate projectCode: example',
    },
    {
      name: 'empty state file path',
      raw: { ...validRaw, stateFilePath: '  ' },
      message: 'inboundMessageIngest.stateFilePath must be a non-empty string',
    },
  ])('rejects $name', ({ raw, message }) => {
    expect(() => parseInboundIngestConfig(raw)).toThrow(message);
  });
});
