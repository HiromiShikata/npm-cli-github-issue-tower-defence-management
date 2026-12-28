import { describe, expect, it } from 'vitest';
import type { ProjectAgentOption } from '../../../../domain/Project';
import { storyTabAgentOptions } from './storyTabAgentOptions';

describe('storyTabAgentOptions', () => {
  it.each([
    {
      name: 'returns an empty list when there are no agent options',
      input: undefined,
      expected: [],
    },
    {
      name: 'returns an empty list for an empty agent option list',
      input: [],
      expected: [],
    },
    {
      name: 'keeps an option that has an agentOptionId as it is',
      input: [{ agentOptionId: 'agent-1', name: 'Alice', color: 'BLUE' }],
      expected: [{ agentOptionId: 'agent-1', name: 'Alice', color: 'BLUE' }],
    },
    {
      name: 'uses the name as agentOptionId for an option without one',
      input: [{ name: 'Bob', color: 'GREEN' }],
      expected: [{ agentOptionId: 'Bob', name: 'Bob', color: 'GREEN' }],
    },
    {
      name: 'keeps every option in order, including options without an agentOptionId',
      input: [
        { agentOptionId: 'agent-2', name: 'Carol', color: 'RED' },
        { name: 'Dan', color: 'GRAY' },
        { agentOptionId: 'agent-3', name: 'Erin', color: 'BLUE' },
      ] satisfies ProjectAgentOption[],
      expected: [
        { agentOptionId: 'agent-2', name: 'Carol', color: 'RED' },
        { agentOptionId: 'Dan', name: 'Dan', color: 'GRAY' },
        { agentOptionId: 'agent-3', name: 'Erin', color: 'BLUE' },
      ],
    },
  ])('$name', ({ input, expected }) => {
    expect(storyTabAgentOptions(input)).toEqual(expected);
  });
});
