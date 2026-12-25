import { describe, expect, it } from 'vitest';
import type {
  ProjectPreparationLimit,
  ProjectPreparationLimitList,
} from '../domain/ProjectPreparationLimit';
import type { Clock } from './adapter-interface/clock';
import type { LocalProjectPreparationLimitRepository } from './adapter-interface/localProjectPreparationLimitRepository';
import type {
  ProjectPreparationLimitGateway,
  ProjectPreparationLimitReadResult,
} from './adapter-interface/projectPreparationLimitGateway';
import { projectPreparationLimitSync } from './projectPreparationLimitSync';

const currentProjects: ProjectPreparationLimit[] = [
  { pjcode: 'project-a', maximumPreparingIssuesCount: 8 },
];

const createClock = (now: Date): Clock => ({ now: () => now });

const createRepository = (
  initialList: ProjectPreparationLimitList | null,
): LocalProjectPreparationLimitRepository & {
  savedLists: ProjectPreparationLimitList[];
} => {
  let list = initialList;
  const savedLists: ProjectPreparationLimitList[] = [];
  return {
    savedLists,
    load: async () => list,
    save: async (nextList) => {
      list = nextList;
      savedLists.push(nextList);
    },
  };
};

const createGateway = (
  result: ProjectPreparationLimitReadResult | Error,
): ProjectPreparationLimitGateway & { calls: number } => {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    readProjectPreparationLimits: async () => {
      calls += 1;
      if (result instanceof Error) throw result;
      return result;
    },
  };
};

describe('projectPreparationLimitSync', () => {
  it('skips an hourly sync when the held list is not due', async () => {
    const now = new Date('2026-12-24T02:59:59Z');
    const repository = createRepository({
      projects: currentProjects,
      syncedAt: new Date('2026-12-24T02:00:00Z'),
    });
    const gateway = createGateway({ kind: 'read', projects: [] });

    await expect(
      projectPreparationLimitSync({
        projectPreparationLimitRepository: repository,
        projectPreparationLimitGateway: gateway,
        clock: createClock(now),
      })({ trigger: 'whenDue' }),
    ).resolves.toEqual({ kind: 'skipped' });
    expect(gateway.calls).toBe(0);
    await expect(repository.load()).resolves.toEqual({
      projects: currentProjects,
      syncedAt: new Date('2026-12-24T02:00:00Z'),
    });
  });

  it('saves a forced read with the current time and project count', async () => {
    const now = new Date('2026-12-24T03:00:00Z');
    const repository = createRepository(null);
    const gateway = createGateway({ kind: 'read', projects: currentProjects });

    await expect(
      projectPreparationLimitSync({
        projectPreparationLimitRepository: repository,
        projectPreparationLimitGateway: gateway,
        clock: createClock(now),
      })({ trigger: 'forced' }),
    ).resolves.toEqual({ kind: 'synced', projectCount: 1 });
    expect(repository.savedLists).toEqual([
      { projects: currentProjects, syncedAt: now },
    ]);
  });

  it('keeps the held list when the gateway is not reached', async () => {
    const heldList: ProjectPreparationLimitList = {
      projects: currentProjects,
      syncedAt: new Date('2026-12-24T00:00:00Z'),
    };
    const repository = createRepository(heldList);
    const gateway = createGateway({ kind: 'notReached' });

    await expect(
      projectPreparationLimitSync({
        projectPreparationLimitRepository: repository,
        projectPreparationLimitGateway: gateway,
        clock: createClock(new Date('2026-12-24T03:00:00Z')),
      })({ trigger: 'forced' }),
    ).resolves.toEqual({ kind: 'notReached' });
    expect(repository.savedLists).toEqual([]);
    await expect(repository.load()).resolves.toEqual(heldList);
  });

  it('propagates gateway errors without changing the held list', async () => {
    const heldList: ProjectPreparationLimitList = {
      projects: currentProjects,
      syncedAt: new Date('2026-12-24T00:00:00Z'),
    };
    const repository = createRepository(heldList);
    const gatewayError = new Error('gateway failed');
    const gateway = createGateway(gatewayError);

    await expect(
      projectPreparationLimitSync({
        projectPreparationLimitRepository: repository,
        projectPreparationLimitGateway: gateway,
        clock: createClock(new Date('2026-12-24T03:00:00Z')),
      })({ trigger: 'forced' }),
    ).rejects.toBe(gatewayError);
    expect(repository.savedLists).toEqual([]);
    await expect(repository.load()).resolves.toEqual(heldList);
  });
});
