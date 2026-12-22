import { parseInboundIngestConfig } from './inboundIngestConfigParse';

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
      projects: [validProject],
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

describe('activity configuration', () => {
  it('parses activity command and own domains', () => {
    expect(
      parseInboundIngestConfig({
        ...validRaw,
        activityCommand: 'activity-tool',
        activityOwnDomains: ['example.com'],
      }),
    ).toMatchObject({
      activityCommand: 'activity-tool',
      activityOwnDomains: ['example.com'],
    });
  });

  it('rejects invalid activity configuration values', () => {
    const cases: unknown[] = ['', '  ', 1, null];
    for (const activityCommand of cases)
      expect(() =>
        parseInboundIngestConfig({ ...validRaw, activityCommand }),
      ).toThrow(
        'inboundMessageIngest.activityCommand must be a non-empty string when set',
      );
    for (const activityOwnDomains of [null, {}, [''], ['example.com', 1]])
      expect(() =>
        parseInboundIngestConfig({ ...validRaw, activityOwnDomains }),
      ).toThrow(
        'inboundMessageIngest.activityOwnDomains must be an array of non-empty strings when set',
      );
  });
});
