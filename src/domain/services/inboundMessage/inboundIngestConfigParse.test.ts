import { parseInboundIngestConfig } from './inboundIngestConfigParse';

const validProject = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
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

  it('requires a valid project board URL and preserves it', () => {
    expect(parseInboundIngestConfig(validRaw).projects[0].projectUrl).toBe(
      'https://github.com/users/example-owner/projects/7',
    );
    expect(() =>
      parseInboundIngestConfig({
        ...validRaw,
        projects: [{ ...validProject, projectUrl: undefined }],
      }),
    ).toThrow('inboundMessageIngest.projects[0].projectUrl');
    expect(() =>
      parseInboundIngestConfig({
        ...validRaw,
        projects: [
          {
            ...validProject,
            projectUrl: 'https://github.com/example-owner/example-tasks',
          },
        ],
      }),
    ).toThrow('inboundMessageIngest.projects[0].projectUrl');
  });

  it('omits the work-need gate when its section is absent', () => {
    expect('workNeedGate' in parseInboundIngestConfig(validRaw)).toBe(false);
  });

  it('returns the work-need gate section when it is present', () => {
    expect(
      parseInboundIngestConfig({
        ...validRaw,
        workNeedGate: {
          model: 'claude-opus-5-5',
          skillsDirectoryPath: '/etc/example/skills',
        },
      }).workNeedGate,
    ).toEqual({
      model: 'claude-opus-5-5',
      skillsDirectoryPath: '/etc/example/skills',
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
      name: 'work-need gate that is not an object',
      raw: { ...validRaw, workNeedGate: 'opus' },
      message: 'inboundMessageIngest.workNeedGate must be an object',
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
