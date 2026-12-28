import type { ProjectAgentOption } from '../../../../domain/Project';

export const storyTabAgentOptions = (
  agentOptions: ProjectAgentOption[] | undefined,
): { agentOptionId: string; name: string; color: string }[] =>
  (agentOptions ?? []).map((option) => ({
    agentOptionId: option.agentOptionId ?? option.name,
    name: option.name,
    color: option.color,
  }));
