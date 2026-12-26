import type { InboundIngestProjectConfig } from '../../entities/inboundMessage/InboundIngestConfig';
import { newTaskLabelNamesOf } from './inboundNewTaskLabelNames';

const project = (
  newTaskLabelRules: InboundIngestProjectConfig['newTaskLabelRules'],
): InboundIngestProjectConfig => ({
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/etc/example/criteria.md',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules,
  maxNewTasksPer10Minutes: 5,
});

describe('newTaskLabelNamesOf', () => {
  it.each([
    {
      name: 'no rules',
      title: 'voicemail from caller',
      rules: [],
      expected: ['inbound-message'],
    },
    {
      name: 'matching rule',
      title: 'voicemail from caller',
      rules: [{ titleIncludesAny: ['voicemail'], labelNames: ['chore'] }],
      expected: ['inbound-message', 'chore'],
    },
    {
      name: 'no matching rule',
      title: 'status update',
      rules: [{ titleIncludesAny: ['voicemail'], labelNames: ['chore'] }],
      expected: ['inbound-message'],
    },
    {
      name: 'deduplicates labels while preserving first occurrence',
      title: 'voicemail from caller',
      rules: [
        {
          titleIncludesAny: ['voicemail'],
          labelNames: ['inbound-message', 'chore'],
        },
        {
          titleIncludesAny: ['caller'],
          labelNames: ['chore', 'status:awaiting-workspace'],
        },
      ],
      expected: ['inbound-message', 'chore', 'status:awaiting-workspace'],
    },
  ])('returns labels for $name', ({ title, rules, expected }) => {
    expect(newTaskLabelNamesOf({ title, project: project(rules) })).toEqual(
      expected,
    );
  });
});
