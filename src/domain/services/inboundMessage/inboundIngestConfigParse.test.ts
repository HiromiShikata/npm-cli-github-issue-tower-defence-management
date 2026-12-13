import { parseInboundIngestConfig } from './inboundIngestConfigParse';

const validProject = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  criteriaFilePath: '/etc/example/criteria.md',
  skipLabelIds: ['Label_2'],
  newTaskLabelNames: ['inbound-message'],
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
