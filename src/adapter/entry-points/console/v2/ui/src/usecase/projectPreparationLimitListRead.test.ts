import { describe, expect, it } from 'vitest';
import type { ProjectPreparationLimitList } from '../domain/ProjectPreparationLimit';
import type { LocalProjectPreparationLimitRepository } from './adapter-interface/localProjectPreparationLimitRepository';
import { projectPreparationLimitListRead } from './projectPreparationLimitListRead';

const cases: { heldList: ProjectPreparationLimitList | null }[] = [
  { heldList: null },
  {
    heldList: {
      projects: [{ pjcode: 'project-a', maximumPreparingIssuesCount: null }],
      syncedAt: new Date('2026-12-24T03:00:00Z'),
    },
  },
];

describe('projectPreparationLimitListRead', () => {
  it.each(cases)('returns the held list: $heldList', async ({ heldList }) => {
    const repository: LocalProjectPreparationLimitRepository = {
      load: async () => heldList,
      save: async () => undefined,
    };

    await expect(
      projectPreparationLimitListRead({
        projectPreparationLimitRepository: repository,
      })(),
    ).resolves.toEqual(heldList);
  });
});
