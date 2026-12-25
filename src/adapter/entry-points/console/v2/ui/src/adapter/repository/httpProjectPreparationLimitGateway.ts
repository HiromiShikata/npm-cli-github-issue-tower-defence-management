import { z } from 'zod';
import type { ProjectPreparationLimitGateway } from '../../usecase/adapter-interface/projectPreparationLimitGateway';

const projectPreparationLimitResponseSchema = z.object({
  projects: z.array(
    z.object({
      pjcode: z.string().min(1),
      maximumPreparingIssuesCount: z.number().int().nonnegative().nullable(),
      repositoryNameWithOwner: z.string().min(1).nullable().optional(),
    }),
  ),
});

export const createHttpProjectPreparationLimitGateway = (
  fetchRequest: typeof fetch,
): ProjectPreparationLimitGateway => ({
  readProjectPreparationLimits: async () => {
    let response: Response;
    try {
      response = await fetchRequest('/v2/api/projects', {
        credentials: 'same-origin',
      });
    } catch {
      return { kind: 'notReached' };
    }

    if ([502, 503, 504].includes(response.status))
      return { kind: 'notReached' };
    if (response.status !== 200)
      throw new Error(
        `Unexpected project list response status ${response.status}`,
      );

    const body: unknown = await response.json();
    return {
      kind: 'read',
      projects: projectPreparationLimitResponseSchema
        .parse(body)
        .projects.map(({ repositoryNameWithOwner, ...project }) =>
          repositoryNameWithOwner === undefined ||
          repositoryNameWithOwner === null
            ? project
            : { ...project, repositoryNameWithOwner },
        ),
    };
  },
});
